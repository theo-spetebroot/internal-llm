import { z } from 'zod';

// Zod compiles its object schemas with `new Function`, and tests at start-up whether it may.
// The Content-Security-Policy of the client forbids it (web/nginx/security-headers.conf), and
// browsers report even that test. Imported before anything that defines a schema.
z.config({ jitless: true });
