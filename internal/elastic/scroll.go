package elastic

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"time"

	"github.com/elastic/go-elasticsearch/v8/esapi"
)

// Document keeps the metadata needed to copy a hit without changing its identity.
type Document struct {
	ID      string          `json:"_id"`
	Routing string          `json:"_routing,omitempty"`
	Source  json.RawMessage `json:"_source"`
}

func (c *Client) ScrollAll(ctx context.Context, index string, batchSize int, query string) (<-chan []Document, <-chan error) {
	docs := make(chan []Document)
	errs := make(chan error, 1)
	if c == nil {
		close(docs)
		errs <- ErrNotConnected
		close(errs)
		return docs, errs
	}
	go func() {
		defer close(docs)
		defer close(errs)
		if err := c.scroll(ctx, index, batchSize, query, docs); err != nil {
			errs <- err
		}
	}()
	return docs, errs
}

// scroll sends every page of index to docs and always clears its cursor.
func (c *Client) scroll(ctx context.Context, index string, batchSize int, query string, docs chan<- []Document) error {
	if batchSize <= 0 {
		return fmt.Errorf("batch size must be positive")
	}
	scrollID := ""
	defer func() {
		if scrollID != "" {
			cleanup, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = c.clearScroll(cleanup, scrollID)
		}
	}()
	q := map[string]any{"match_all": map[string]any{}}
	if query != "" && query != "*" {
		q = map[string]any{"query_string": map[string]any{"query": query}}
	}
	raw, _ := json.Marshal(map[string]any{"size": batchSize, "query": q, "sort": []string{"_doc"}, "stored_fields": []string{"_routing"}, "_source": true})
	resp, err := c.es.Search(c.es.Search.WithContext(ctx), c.es.Search.WithIndex(index), c.es.Search.WithBody(bytes.NewReader(raw)), c.es.Search.WithScroll(2*time.Minute))
	for {
		// err is this page's request error. Assign it, never redeclare it here,
		// or a failed continuation would be lost and its nil response parsed.
		page, readErr := readScrollPage(resp, err)
		if readErr != nil {
			return readErr
		}
		if page.ScrollID != "" {
			scrollID = page.ScrollID
		}
		hits, pageErr := page.documents()
		if pageErr != nil || len(hits) == 0 {
			return pageErr
		}
		select {
		case docs <- hits:
		case <-ctx.Done():
			return ctx.Err()
		}
		raw, _ = json.Marshal(map[string]any{"scroll": "2m", "scroll_id": scrollID})
		resp, err = c.es.Scroll(c.es.Scroll.WithContext(ctx), c.es.Scroll.WithBody(bytes.NewReader(raw)))
	}
}

// scrollPage is one search or scroll response.
type scrollPage struct {
	ScrollID string `json:"_scroll_id"`
	TimedOut bool   `json:"timed_out"`
	Shards   struct {
		Failed int `json:"failed"`
	} `json:"_shards"`
	Hits *struct {
		Hits []Document `json:"hits"`
	} `json:"hits"`
}

// readScrollPage decodes a response into a fresh value, so an error or a
// missing field can never replay the previous page.
func readScrollPage(resp *esapi.Response, err error) (*scrollPage, error) {
	if err != nil {
		return nil, fmt.Errorf("scroll request: %w", err)
	}
	body, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil {
		return nil, fmt.Errorf("read scroll: %w", err)
	}
	if resp.IsError() {
		return nil, fmt.Errorf("scroll failed (status %d): %s", resp.StatusCode, body)
	}
	var page scrollPage
	if err := json.Unmarshal(body, &page); err != nil {
		return nil, fmt.Errorf("parse scroll: %w", err)
	}
	return &page, nil
}

// documents returns the page's hits, or an error if the page is incomplete.
// An empty result marks the end of the scroll.
func (p *scrollPage) documents() ([]Document, error) {
	if p.TimedOut || p.Shards.Failed > 0 {
		return nil, fmt.Errorf("incomplete scroll response (timeout=%t, failed shards=%d)", p.TimedOut, p.Shards.Failed)
	}
	if p.Hits == nil || p.Hits.Hits == nil {
		return nil, fmt.Errorf("scroll response missing hits")
	}
	if len(p.Hits.Hits) == 0 {
		return nil, nil
	}
	if p.ScrollID == "" {
		return nil, fmt.Errorf("scroll response missing cursor")
	}
	for _, doc := range p.Hits.Hits {
		if doc.ID == "" || len(doc.Source) == 0 || bytes.Equal(doc.Source, []byte("null")) {
			return nil, fmt.Errorf("scroll hit missing _id or _source")
		}
	}
	return p.Hits.Hits, nil
}

func (c *Client) clearScroll(ctx context.Context, scrollID string) error {
	raw, _ := json.Marshal(map[string]string{"scroll_id": scrollID})
	resp, err := c.es.ClearScroll(c.es.ClearScroll.WithContext(ctx), c.es.ClearScroll.WithBody(bytes.NewReader(raw)))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.IsError() {
		return fmt.Errorf("clear scroll failed (status %d)", resp.StatusCode)
	}
	return nil
}

func (c *Client) BulkInsert(ctx context.Context, index string, docs []Document) (int, error) {
	if c == nil {
		return 0, ErrNotConnected
	}
	if len(docs) == 0 {
		return 0, nil
	}
	var buf bytes.Buffer
	encoder := json.NewEncoder(&buf)
	for _, doc := range docs {
		if doc.ID == "" || len(doc.Source) == 0 || bytes.Equal(doc.Source, []byte("null")) {
			return 0, fmt.Errorf("document missing _id or _source")
		}
		metadata := map[string]string{"_id": doc.ID}
		if doc.Routing != "" {
			metadata["routing"] = doc.Routing
		}
		if err := encoder.Encode(map[string]any{"index": metadata}); err != nil {
			return 0, err
		}
		// Encoding RawMessage compacts multiline JSON into one NDJSON record.
		if err := encoder.Encode(doc.Source); err != nil {
			return 0, fmt.Errorf("encode document: %w", err)
		}
	}
	resp, err := c.es.Bulk(bytes.NewReader(buf.Bytes()), c.es.Bulk.WithContext(ctx), c.es.Bulk.WithIndex(index))
	if err != nil {
		return 0, fmt.Errorf("bulk insert: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, fmt.Errorf("read bulk response: %w", err)
	}
	if resp.IsError() {
		return 0, fmt.Errorf("bulk failed (status %d): %s", resp.StatusCode, body)
	}
	var result struct {
		Errors bool `json:"errors"`
		Items  []map[string]struct {
			Status int             `json:"status"`
			Error  json.RawMessage `json:"error"`
		} `json:"items"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return 0, fmt.Errorf("parse bulk response: %w", err)
	}
	if len(result.Items) != len(docs) {
		return 0, fmt.Errorf("bulk response has %d items for %d documents", len(result.Items), len(docs))
	}
	succeeded := 0
	for _, item := range result.Items {
		op, ok := item["index"]
		if ok && op.Status >= 200 && op.Status < 300 && (len(op.Error) == 0 || string(op.Error) == "null") {
			succeeded++
		}
	}
	if result.Errors || succeeded != len(docs) {
		return succeeded, fmt.Errorf("bulk insert incomplete: %d/%d documents succeeded", succeeded, len(docs))
	}
	return succeeded, nil
}
