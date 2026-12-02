---
"fastify-messaging": major
---

Reliability hardening. Breaking changes:

- `publish()` / `publishToFanout()` now wait for the broker's confirm and throw `PublishError` when not connected or when the broker rejects the message. They no longer return `false`.
- A failing message with no `retry` or DLX configured is parked in `<queueName>.dlq` instead of being requeued forever. Every named subscription now declares that queue. On temporary (unnamed) queues it is redelivered once, then dropped.
- `subscribeToFanout` now applies `arguments`, `durable`, `exclusive` and `autoDelete`. If you passed arguments before (they were ignored), an existing queue may need recreating.

Also:

- `mandatory: true` makes `publish()` throw `PublishError` for messages no queue is bound for.
- Every published message gets a `messageId` (a UUID unless set).
- `gracefulShutdown()` cancels consumers before draining, so no new messages arrive during shutdown.
- `replayDeadLetters()` stops after the messages parked when it started.
- `x-error` / `x-error-stack` headers on dead-lettered messages are capped at 1000 / 2000 characters.
