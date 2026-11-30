/**
 * The multiline-string config.toml cases that both the configured-model reader (PRD §5.3
 * `isDefault`, C-API-23) and the `setModel` restore (C-CODEX-14) must read the way Codex
 * 0.172 does, through the one shared scanner.
 */

/** Lines ahead of a root `model` whose keys and headers sit only inside strings or comments. */
export const valueTextAhead: readonly (readonly [string, readonly string[]])[] = [
  ["a multiline basic string", ['notes = """', 'model = "gpt-wrong"', "", '"""']],
  ["a multiline literal string", ["notes = '''", "[profiles.wrong]", "'''"]],
  [
    "instructions with a Markdown link line",
    ["developer_instructions = '''", "[the docs](https://example.com)", "'''"],
  ],
  ["an escaped quote in a multiline string", ['notes = """say \\"""', 'model = "x"', '"""']],
  ["a comment quoting a delimiter", ['# notes = """']],
  [
    "single-line strings quoting delimiters",
    [`a = "'''"`, `b = '"""'`, "c = 'C:\\' # it's \"\"\""],
  ],
  ["a multiline string closed on its line", ['notes = """one""" # """']],
  ["an unterminated single-line string", ['notes = "open']],
];

/**
 * A `model` key set to `gpt-6.1-sol` in each triple-quoted form. Codex 0.172 reads each as
 * that model; a multiline one loses the newline after its opening delimiter.
 */
export const tripleQuotedModels: readonly (readonly [string, string])[] = [
  ["a triple-quoted basic string", 'model = """gpt-6.1-sol"""'],
  ["a triple-quoted string under an escaped key", String.raw`"m\u006fdel" = """gpt-6.1-sol"""`],
  ["a triple-quoted literal string", "model = '''gpt-6.1-sol'''"],
  ["a multiline basic string", 'model = """\ngpt-6.1-sol"""'],
  ["a multiline literal string", "model = '''\ngpt-6.1-sol'''"],
  ["a multiline basic string with CRLF line ends", 'model = """\r\ngpt-6.1-sol"""'],
  [
    "a multiline basic string with a continued line",
    ['model = """gpt-6.1-\\', "", '    sol"""'].join("\r\n"),
  ],
];
