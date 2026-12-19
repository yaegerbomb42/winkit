# Shared asset tests

Dependency-free `node:test` coverage for shared site assets. No browser,
network, or npm install needed.

```bash
node --test "tests/shared/*.test.mjs"
```

| Test | Covers |
|---|---|
| `apps-registry.test.mjs` | `assets/apps-registry.json`: parses, has a version and unique non-empty apps; fails on broken `direct` links. |
