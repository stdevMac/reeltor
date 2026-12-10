// The provider tests import @reeltor/conversation, which transitively loads
// @reeltor/db's client — and that module throws at import time when
// DATABASE_URL is unset. The eval unit tests never actually open a connection
// (buildPrompt is pure and the LLM is faked), so a placeholder URL is enough to
// satisfy the module-load guard. Mirrors packages/conversation/tests/setup.ts.
process.env.DATABASE_URL ??=
  'postgres://reeltor:reeltor@localhost:5433/reeltor_test';
