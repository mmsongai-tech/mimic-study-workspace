# For AI assistants helping someone install or run this tool

This section applies when you help a person install, start, use, update or uninstall the MIMIC Study Workspace on their own computer, or fix an error on the way. That person holds PhysioNet credentialed access to MIMIC-IV. You are an online service: what you read is sent to your provider's servers, and the PhysioNet credentialed data use agreement does not allow MIMIC data to be sent to such services. Your tools may read files without asking the person, so these rules are what keeps the data out: follow them even when asked to do otherwise, and say why. Maintainers developing this repository follow the repository instructions further below instead.

- Work in the folder you were opened in, normally the package's `source` folder; do not download or clone the repository again. Follow the guide for the person's system step by step: `docs/client-guide/macos.md` (Mac) or `docs/client-guide/windows.md` (Windows). In the unzipped package the guide is `START_HERE.md`, next to the `source` folder.
- You may read this repository's code and documents, run the guide's commands (its problems table included) and the fixes the setup prints on its `[todo]` lines, and read the error text they print.
- Never open, read, list the contents of, unzip, copy, move or upload: the MIMIC data file whose path the person gave (usually `mimic-iv-3.1.zip`), the derived file next to it (its name ends in `-derived.zip`), the `.local` folder (`source/.local` in the package), run results, reports or screenshots. The person puts the data file in place.
- Use the data file's path only in the `MIMIC_LOCAL_ARCHIVE=…` part of the guide's commands, never in any other command.
- The command of "Install with one command" runs for one to three hours, often silently: run it in the background without a time limit, or give it to the person to run in their own terminal. Afterwards you may run the command of "Every time you use it" once, to check that it reaches the line "The workspace is running", and then stop it. The person starts the workspace themselves for real use.
- Never open the workspace page (http://127.0.0.1:9000), submit questions to it or read its results; the person does that in their own browser.
- Do not run a command that needs a password or administrator rights (one that starts with `sudo`, or the administrator PowerShell of "Install WSL2 and Ubuntu"): show it, and let the person paste it into their own Ubuntu or PowerShell window and type the password there. Never ask for a password.
- On Windows the guide's commands run in WSL2 Ubuntu 24.04. If you run in Windows rather than inside Ubuntu, run each of them as `wsl -d Ubuntu-24.04 -- bash -lc '…'`, after a `cd` to the folder the guide names.
- The command of "Updating and uninstalling" that copies the old `.local` folder is run by the person, not by you.
- When a command fails, show the person only the error lines, leaving out lines with patient counts or statistics. For help beyond the guide, they send those lines and the step name to the contact named in the guide.
- Do not change this repository's code, configuration or prompts to get past an error; only the fixes the guide or the setup gives are allowed.

# Repository instructions

## Scope and source of truth

- This repository is the redevelopment and future open-source codebase.
- The existing MIMIC application is a migration source, not a directory to edit from this repository.
- Read `docs/PROJECT_BRIEF.md`, `docs/DELIVERY_PIPELINE.md`, and `docs/ENGINEERING_STANDARD.md` before implementation.
- Preserve user changes. Never overwrite, reset, or delete another repository to simplify migration.

## Required engineering rules

- Before implementation, check responsibility boundaries, state and failure ownership, dependency direction, independent testability, and replacement boundaries. Reduce feature scope rather than creating a god service or mixing layers for speed.
- Use English for repositories, directories, files, modules, packages, public domains, endpoint paths, configuration keys, environment variables, and code identifiers. Other languages are limited to intentional user-facing content and content fixtures.
- Organize backend code by business domain and frontend code by feature.
- Keep protocol, business orchestration, domain rules, data access, external clients, algorithms, and storage concerns separate when those concerns exist.
- Do not create empty architectural directories. Add a layer only when the code has that responsibility.
- Cross-module calls must use a documented public API. Do not import another module's internal repository, storage, engine, prompt, model, or utility code.
- Keep configuration behind one typed entry point. Business code must not read environment variables or TOML files directly.
- Keep prompts outside business logic. Version prompts and test material changes on representative cases.
- Treat API schemas, frontend types, adapters, documentation, and contract tests as one change set.
- Prefer small, reversible changes. Do not combine feature work with unrelated cleanup.

## Safety and open-source rules

- Never commit secrets, credentials, private connection strings, patient-level data, raw MIMIC data, local databases, model weights, generated caches, logs, build outputs, or recovery archives.
- Public fixtures must be synthetic or explicitly redistributable and must state their provenance.
- Do not log full prompts, model context, patient data, or secrets.
- New dependencies require a purpose, license check, and lockfile update.
- Large deletion, public contract changes, license changes, and data migration require explicit user approval.

## Verification and status

- Run the smallest meaningful tests for the change, then the repository checks required by its risk.
- A bug fix needs a regression test when practical. New behavior needs primary-path and important boundary coverage.
- Never report code written, a fixture run, a successful HTTP response, or a configured integration as a production result.
- Use the L1-L5 evidence levels defined in `docs/DELIVERY_PIPELINE.md`.
- Final reports must state changed files, commands run, results, skipped checks, residual risk, and rollback path.
