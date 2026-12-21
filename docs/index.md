# Hermes Stage Documentation

Hermes Stage is a terminal room for several Hermes profiles. Start with the
install path, then read the room model before changing configuration.

## Start here

1. [Getting started](getting-started.md): requirements, installation, and first run.
2. [Using Stage](using-stage.md): room model, profile lenses, mentions, approvals, and tool trails.
3. [Configuration](configuration.md): roster filters, profile skins, capacity checks, and state paths.

## Reference

- [Architecture](architecture.md): how the shared room, gateway sessions, and event flow fit together.
- [Native surfaces](native-surfaces.md): which Hermes surfaces the plugin can call from Node versus Python.
- [Development](development.md): repository layout, tests, release process, and hooks.
- [Security and disclosures](security.md): local network behavior, credential handling, and stored state.

## Documentation conventions

Paths in examples are relative to the repository root unless stated otherwise.
`$HERMES_HOME` means the active Hermes home. The default profile uses `~/.hermes`.
Skin examples use the `branding` block in a profile skin file.

Back to the [README](../README.md).
