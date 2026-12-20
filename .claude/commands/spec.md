---
description: Grill me about a change, then write a spec the orchestrator can run
argument-hint: <feature or bug in a few words>
---
Grill me about this change until we both understand it: $ARGUMENTS

How to interview:
- Ask one question at a time and wait for my answer.
- Read the relevant code first so your questions are concrete, not generic.
- Cover: the goal, who it's for, current behavior vs wanted behavior, edge cases, failure modes, what must not change, and what's out of scope.
- Push back on vague answers. "It should work well" is not an answer.
- Keep going until you could write every done_when line as a test that fails today and passes after the change.

Then write the spec:
- Copy the structure of `specs/TEMPLATE.md` exactly, including the `## done_when` heading.
- Save it as `specs/NNN-short-slug.md`, where NNN is the next free number.
- Every done_when line must be observable behavior a test can check, not an implementation detail.
- Set `status: ready` only if I say the spec is final. Otherwise leave `status: draft`.
- Don't write any code or tests. Show me the spec and stop.
