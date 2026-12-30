## What and why

<!-- What this changes, and why. Link the task or issue. -->

## Definition of done

- [ ] `pnpm check` passes
- [ ] `pnpm check:full` passes (wp-env: integration suite, plugin smoke test, parity with 0 differences)
- [ ] Every CI job is green
- [ ] Tests cover every new behavior; no skipped or focused tests, no PHPStan baseline
- [ ] Every `phpcs:ignore`, `@ts-expect-error` and `eslint-disable` says why
- [ ] A changeset, if users will notice the change
- [ ] The README follows any changed option, command, hook or endpoint
- [ ] Fixtures and examples use invented data; no co-author or "Generated with" trailers
