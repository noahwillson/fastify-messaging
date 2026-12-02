# fastify-messaging

## 2.0.0

### Upgrading from 1.x

- `publish()` no longer returns `false`. Replace `if (!(await publish(...)))` fallbacks (e.g. saving the message for a later retry) with `try { await publish(...) } catch (err) { ... }`. Un-awaited `publish()` calls now need a `.catch()`.
- Named subscriptions without `retry` or a DLX now park failing messages in `<queueName>.dlq` instead of requeueing them forever.
- Subscriptions that use `subscribeWithDLX` with their own `x-dead-letter-*` arguments keep their queues exactly as before.

### Major Changes

- 3b8732c: Reliability hardening. Breaking changes:

  - `publish()` / `publishToFanout()` now wait for the broker's confirm and throw `PublishError` when not connected or when the broker rejects the message. They no longer return `false`.
  - A failing message with no `retry` or DLX configured is parked in `<queueName>.dlq` instead of being requeued forever. Every named subscription now declares that queue. On temporary (unnamed) queues it is redelivered once, then dropped.
  - `subscribeToFanout` now applies `arguments`, `durable`, `exclusive` and `autoDelete`. If you passed arguments before (they were ignored), an existing queue may need recreating.
  - New dead-letter queues are quorum queues with no delivery limit (RabbitMQ 3.10+; tested on 3.13 and 4.1). Set `deadLetterQueueType: "classic"` to opt out. Existing DLQs are not changed.

  Also:

  - `mandatory: true` makes `publish()` throw `PublishError` for messages no queue is bound for.
  - Every published message gets a `messageId` (a UUID unless set).
  - `gracefulShutdown()` cancels consumers before draining, so no new messages arrive during shutdown.
  - `replayDeadLetters()` stops after the messages parked when it started, and throws `PublishError` (leaving the message parked) when its target is unroutable.
  - Retry and dead-letter copies are published as mandatory: if one reaches no queue (e.g. a `deadLetterExchange` with nothing bound), the original is requeued instead of being acked and lost.
  - `x-error` / `x-error-stack` headers on dead-lettered messages are capped at 1000 / 2000 characters.

### Minor Changes

- `publish()` runs on its own channel, so a publish that makes the broker close its channel (e.g. a missing exchange) no longer restarts the consumers.
- Dead-letter tools: `getQueueDepth()`, `peekDeadLetters()` and `purgeDeadLetters()`.
- Metrics events: `processed`, `retried` and `dead_lettered` (`MessageProcessedEvent` / `MessageFailedEvent`).
- `getPublishHeaders` adds headers (e.g. trace context) to every published message.
- 3688cfa: Add `deadLetterTtl` to cap how long dead-lettered messages are kept (expired messages are deleted permanently). The global `deadLetterQueue` is now declared only if missing, so changing its arguments no longer breaks the connection with a 406.

## 1.3.0

### Minor Changes

- ea7237f: Express and plain Node.js support.

  - New entry points: `fastify-messaging/core` (no Fastify), `fastify-messaging/express` (core + Express adapter) and `fastify-messaging/fastify`. The root import is unchanged. Deep imports into `dist/` keep working, and TypeScript `moduleResolution: node` resolves the subpaths through `typesVersions`.
  - `expressMessaging(app, options)` connects the client, exposes the API on `app.locals.messaging` and `req.messaging`, supports `requireConnection`, `logger` and `shutdownTimeout`, and returns `shutdown()`. Works with Express 4 and 5 and needs no express typings.
  - `fastify` and `express` are optional peer dependencies, so Express apps no longer get Fastify installed.
  - The client no longer keeps the process alive on its own: the background health check starts only after reconnecting gave up, and is unref'd.

- 117a514: Fastify plugin: Fastify 5 support and new options.

  - Supports Fastify 4 and 5 (the plugin used to throw `expected '4.x' fastify version` on Fastify 5).
  - `requireConnection` makes `app.ready()`/`listen()` fail when the broker is unreachable, and stops background reconnects.
  - Client logs go to `fastify.log` by default (`useFastifyLogger: false` to opt out). Any client now accepts a `logger` (pino/winston/console compatible) through config or `setLogger()`.
  - `shutdownTimeout` is passed to `gracefulShutdown()` on `app.close()`.
  - `fastify.messaging` adds `isConnected()` and `getConnectionStatus()`; `FastifyMessagingOptions` and `FastifyMessaging` types are exported.
  - `MessagingClient` gains `setLogger()`, `getLogger()`, `setLogLevel()` and a default `getConnectionStatus()`.

- 683bfee: RabbitMQ client reliability fixes and delayed retry for failed messages.

  New:

  - `retry` subscription option: delayed retries through per-delay TTL queues, then dead-lettering with error headers. `Message.retryCount` exposes the attempt number.
  - `replayDeadLetters(queue)` moves parked messages back to the queue they failed in.

  Fixes:

  - `frameMax`, `heartbeat` and `vhost` config were ignored (amqplib only reads them from the URL). Connecting to RabbitMQ 4.1+ failed unless the URL contained `?frameMax=`. `frameMax` now defaults to 131072.
  - Emitting `error` with no listener threw: `connect()` rejected without scheduling a reconnect, and handler or connection errors crashed the process.
  - `ackMode: "auto"` acked messages on a `noAck` consumer, which closed the channel on every message. Auto mode now acks after the handler resolves.
  - A server-closed channel (e.g. 406) was never recovered; the connection is now recycled and subscriptions restored.
  - A failed setup after the socket opened left the client stuck as "connected".
  - A concurrent `publish()`/`subscribe*()` during `connect()` no longer fails; they wait for the in-flight connection.
  - `close()` no longer triggers a reconnect.
  - `onReconnect` callbacks and the `reconnected` event now fire.
  - `maxReconnectAttempts`, `reconnectInterval`, `reconnectBackoffMultiplier`, `maxReconnectDelay`, `initialConnectionRetries` and `initialConnectionDelay` are honoured.
  - Subscription ids stay valid across reconnects, and `unsubscribe()` works while disconnected.
  - `subscribeToFanout` declares its fanout exchange (it failed with 404 before any publisher had run).
  - `subscribeWithDLX` handler errors go to its own DLX instead of being requeued forever (or sent to the global DLX).
  - New DLQs no longer inherit the main queue's arguments (e.g. `x-message-ttl` silently expired dead letters). Existing DLQs are left as they are.
  - Messages moved to a DLX are published with confirms before the original is acked; a manual handler that acks and then throws no longer double-acks.

  Behaviour changes:

  - `subscribe()` now rejects with `SubscriptionError` when the broker refuses the queue or binding (it used to resolve with an id for a subscription that never worked).
  - Unparseable (non-JSON) messages without retry or a DLX are rejected instead of requeued in a loop.

## 1.2.9

### Patch Changes

- framemax fix

## 1.2.8

### Patch Changes

- 2659812: feat(rabbitmq): add frameMax support

## 1.2.6

### Patch Changes

- e570ff0: documentation

## 1.2.5

### Patch Changes

- 0694bb8: assertExchange

## 1.2.4

### Patch Changes

- 2f112c3: exchange_name_subs

## 1.2.3

### Patch Changes

- e2b0657: minor dlq

## 1.2.2

### Patch Changes

- 9454a5a: dlq routing

## 1.2.1

### Patch Changes

- c165f88: Connection monitoring

## 1.2.0

### Minor Changes

- cf3cddb: support for dlx

## 1.1.3

### Patch Changes

- d42906a: Fix: Add more types

## 1.1.2

### Patch Changes

- 0c5e4b6: minor changes to add ack

## 1.1.1

### Patch Changes

- ef16357: Added the newfeatures to the documentation

## 1.1.0

### Minor Changes

- a52a3cb: DlX,Reconnect,PublishFanout,Gracefull shutdown
