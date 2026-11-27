# ask-pi

[简体中文](README.zh-CN.md)

An interactive capability router for the [Pi coding agent](https://github.com/badlogic/pi-mono).
Inspired by `ask-matt`, it helps you use `/ask-pi` when you cannot remember which extensions, built-in commands, skills, or workflows are available in your current environment.

The GitHub-distributed version uses English by default. It automatically switches to Chinese when the question contains Chinese text.

## Features

- **Live capability catalog**: discovers Pi built-in commands, extension commands, prompt templates, loaded skills, passive extensions, and available tools.
- **Documentation first**: verifies command details against allowlisted `SKILL.md`, `llms.txt`, `README.md`, and related documents instead of guessing.
- **Isolated side channel**: reuses the model selected for the current session without reading the main conversation or writing ask-pi exchanges into its context.
- **Actionable recommendations**: validates recommended slash commands and can insert a selected command into Pi's main editor.
- **Personal quick-reference notes**: use `~/.pi/agent/ask-pi/notes.md` for shortcuts, preferred workflows, and personal reminders.

## Requirements

- A working installation of Pi coding agent.
- A model selected for the current session; run `/model` first if needed.
- Node.js to run the repository tests.

## Installation

### From GitHub

```bash
pi install https://github.com/TAOMA-06/ask-pi.git
```

### From a local directory

After cloning this repository, run the following from its root:

```bash
pi install .
```

If Pi is already open, reload once after installation:

```text
/reload
```

## Usage

Ask a question directly:

```text
/ask-pi How can I adjust the review mode when permissions keep blocking me?
```

Open the question dialog:

```text
/ask-pi
```

View or initialize personal quick-reference notes:

```text
/ask-pi notes
```

The notes are stored at:

```text
~/.pi/agent/ask-pi/notes.md
```

## Overlay shortcuts

| Key | Action |
| --- | --- |
| `Up` / `Down` | Select a recommended command; scroll the answer when there are no recommendations |
| `Enter` / `1`-`9` | Fill the selected command into Pi's main editor and close the overlay |
| `j` / `k` | Scroll the answer down / up |
| `PageUp` / `PageDown` | Scroll the answer one page |
| `f` / `Tab` | Ask a follow-up in the side channel |
| `s` / `Ctrl+S` | Save this exchange as a local display card without adding it to the main model context |
| `Esc` / `q` | Close the overlay |

## How it works

1. Collect the current session's built-in commands, extension commands, skills, tools, and installed packages.
2. Match the question to the capability catalog with the selected model.
3. Read allowlisted documents for capabilities that require detailed information.
4. Return advice and validate commands under `### Recommended entry points` against the live catalog.
5. Let the user fill a selected recommendation directly into the main editor.

Document reads are restricted by path and directory allowlists. ask-pi does not read arbitrary absolute paths or files outside registered roots.

## Development and tests

```bash
git clone https://github.com/TAOMA-06/ask-pi.git
cd ask-pi
npm test
```

Tests use Node.js's built-in test runner and cover capability discovery, document allowlisting, side-channel tool use, recommendation validation, and shortcuts.

## Contributing

Issues and pull requests are welcome. Run this before submitting:

```bash
npm test
```

## License

This project is licensed under the [MIT License](LICENSE).
