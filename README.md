# ShopOS

Offline-first retail ERP for Indian shops: a Windows till (Tauri 2, React,
SQLite) with all business logic in a pure TypeScript core, a vendor portal,
and a customer storefront.

Where to read:

- **[docs/manual/](docs/manual/README.md)**: the developer manual. Start with
  chapter 1 (orientation) and chapter 2 (the rules).
- **[CLAUDE.md](CLAUDE.md)**: the rules that are not negotiable, in brief.
- **[docs/schema.md](docs/schema.md)**: the whole database, generated from
  the migrations.
- **[docs/specs/progress.md](docs/specs/progress.md)**: where the plan has
  got to, and why.

```bash
npm install
npm test                                 # every project, from the root
npm run typecheck
cargo test --workspace
npm run tauri:dev -w @shopos/pos         # the till; needs Rust and the MSVC build tools
```
