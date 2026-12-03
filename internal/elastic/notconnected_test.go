package elastic

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

// Every method of a nil client, the dashboard side nobody has connected yet,
// fails with ErrNotConnected rather than panicking.
func TestNilClientIsNotConnected(t *testing.T) {
	var c *Client
	value := reflect.ValueOf(c)
	errorType := reflect.TypeOf((*error)(nil)).Elem()
	for i := 0; i < value.NumMethod(); i++ {
		method := value.Type().Method(i)
		t.Run(method.Name, func(t *testing.T) {
			args := make([]reflect.Value, method.Type.NumIn()-1)
			for j := range args {
				in := method.Type.In(j + 1)
				if in == reflect.TypeOf((*context.Context)(nil)).Elem() {
					args[j] = reflect.ValueOf(context.Background())
				} else {
					args[j] = reflect.Zero(in)
				}
			}
			results := value.Method(i).Call(args)
			last := results[len(results)-1]
			switch {
			case last.Type() == errorType:
				if err, _ := last.Interface().(error); !errors.Is(err, ErrNotConnected) {
					t.Fatalf("returned %v, want ErrNotConnected", err)
				}
			case method.Name == "ScrollAll":
				if _, open := <-results[0].Interface().(<-chan []Document); open {
					t.Fatal("documents channel is open")
				}
				if err := <-results[1].Interface().(<-chan error); !errors.Is(err, ErrNotConnected) {
					t.Fatalf("returned %v, want ErrNotConnected", err)
				}
			}
		})
	}
}
