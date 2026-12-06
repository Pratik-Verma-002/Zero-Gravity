# Upgrading

```bash
npm update -g @zero-gravity/zero-gravity
zg --version
zg doctor
```

## What is preserved

User data is never stored inside the installed package. Configuration, sessions, memory, the optional index, the audit log and extension data are in your config/data directories (`zg config path` shows the location), so an upgrade, reinstall or uninstall leaves them alone. Project files are never touched by an upgrade.

Tested (development sandbox, a packed tarball extracted into a temporary prefix): reinstalling over an existing install and removing the package left `config.json` byte-for-byte unchanged. A real `npm update -g` from the registry has not been tested because nothing is published.

## Versioning and breaking changes

zg follows Semantic Versioning. Breaking changes only happen in a MAJOR version (and, while the version is 0.x, may also happen in a MINOR version; they are always listed under "Changed" or "Removed" in `cli/CHANGELOG.md`). Configuration files carry a `version` field and are migrated on load; a file written by a newer zg than the one installed is refused rather than rewritten.

## Downgrading

`npm install -g @zero-gravity/zero-gravity@<version>`. A configuration migrated by a newer version may not be readable by an older one; zg then refuses to load it instead of overwriting it. Keep a copy of the config directory before a major upgrade if you may want to go back.
