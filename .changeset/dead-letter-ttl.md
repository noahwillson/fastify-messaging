---
"fastify-messaging": minor
---

Add `deadLetterTtl` to cap how long dead-lettered messages are kept (expired messages are deleted permanently). The global `deadLetterQueue` is now declared only if missing, so changing its arguments no longer breaks the connection with a 406.
