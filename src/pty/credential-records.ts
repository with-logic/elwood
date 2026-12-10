/**
 * The clean launch shell's step that reports the CLI's credential values to Elwood as salted
 * digests (PRD §4.2, C-PTY-10), so Elwood can mask them in the startup screen it reports (§5.4,
 * C-ATTN-06) without ever holding them. The values are the ones the CLI receives, startup files'
 * exports included, which Elwood's own environment need not show.
 */
import { declaredNamesInSubstitution } from "../core/shell.ts";

/** How many values one launch reports at most. */
export const maxCredentialRecords = 64;
/** The hexadecimal digits of a SHA-256 digest. */
export const sha256HexChars = 64;
/** A credential record's OSC, before its nonce: one no terminal acts on. */
export const credentialRecordOsc = "7766;elwood-credential";
/** A name containing one of these words, in any letter case, names a credential. */
export const credentialWords = [
  "key",
  "token",
  "secret",
  "password",
  "credential",
  "auth",
] as const;

/** A value has at least this many characters before it is reported. */
const minValueChars = 8;
/**
 * Each tool the step may hash with, in order of preference, by absolute path: never one the
 * startup files' `PATH` finds. `sha256sum` prints `<digest>  -`; `openssl` prints the digest
 * alone or after `= `.
 */
const hashTools = "/usr/bin/sha256sum /sbin/sha256sum /bin/sha256sum /usr/bin/openssl";
const hexDigits = /^[0-9a-f]+$/;

/** A `case` pattern for `word` in any letter case: `key` becomes `*[Kk][Ee][Yy]*`. */
function anyCase(word: string): string {
  return `*${[...word].map((letter) => `[${letter.toUpperCase()}${letter}]`).join("")}*`;
}

/**
 * Shell code for the clean shell (`cleanShellExec`) that writes to `/dev/tty`, for each of at
 * most 64 credential values of eight characters or more, the record `ESC ] 7766 ;
 * elwood-credential ; <nonce> ; <bytes> ; <digest> BEL`: the value's length in bytes, and the
 * lowercase hexadecimal SHA-256 digest of `salt` followed by the value. Then it writes the count
 * record, `ESC ] 7766 ; elwood-credential ; <nonce> ; count ; <n> BEL`, of how many values it
 * meant to report, so Elwood knows when one is missing: a hash that failed, a shell with no
 * tool, or a record another writer split (§5.4). With no `/usr/bin/sed` to list the exported
 * names or `/usr/bin/awk` to drop repeats, or when `export -p`, `sed` or `awk` fails, it writes
 * no count at all. Each name counts once: `export -p` prints a value's lines as they are, so a
 * value can repeat another variable's name, which must not use up the 64; `awk` drops the
 * repeats in one pass, so the step stays linear in the names. A value with a box drawing,
 * block element or geometric shape character (U+2500 to U+25BF) is counted but has no record,
 * so the launch reports fixed text: the masking never matches one. A background job of its own hashes each value and passes the
 * result back through a pipe, in a write too short to mix with another's; then the shell writes
 * the records one at a time, so none of them can land inside another. Each value reaches the
 * tool on its standard input through the shell's own `printf`, never in a command line, and
 * nothing is written to a file. A value with whitespace in it is not reported: the masking never
 * matches one. A word of `export -p` that is not a set variable's name reports nothing. Inside
 * the command substitution each `case` pattern opens with `(`, which bash 3.2 needs there.
 * `nonce` and `salt` must be lowercase hexadecimal digits.
 */
export function credentialRecordStep(launch: { readonly nonce: string; readonly salt: string }) {
  const { nonce, salt } = launch;
  if (!(hexDigits.test(nonce) && hexDigits.test(salt)))
    throw new TypeError("A credential record's nonce and salt are lowercase hexadecimal digits.");
  return String.raw`elwood_tool=; elwood_tool_args=
for elwood_candidate in ${hashTools}; do if [ -x "$elwood_candidate" ]; then elwood_tool=$elwood_candidate; break; fi; done
case $elwood_tool in *openssl) elwood_tool_args="dgst -sha256" ;; esac
elwood_records=$([ -x /usr/bin/sed ] && [ -x /usr/bin/awk ] || exit
elwood_exports=$(export -p 2>/dev/null) || exit
elwood_names=${declaredNamesInSubstitution("elwood_exports", "[A-Za-z_][A-Za-z0-9_]*")} || exit
elwood_names=$(printf '%s\n' "$elwood_names" | /usr/bin/awk '!seen[$0]++' 2>/dev/null) || exit
elwood_box1=$(printf '\342\224'); elwood_box2=$(printf '\342\225'); elwood_block=$(printf '\342\226')
elwood_count=0; for elwood_name in $elwood_names; do
case $elwood_name in (${credentialWords.map(anyCase).join("|")}) ;; (*) continue ;; esac
[ "$elwood_count" -lt ${maxCredentialRecords} ] || break
eval "elwood_value=\${$elwood_name-}"
case $elwood_value in (*[[:space:]]*) continue ;; esac
[ "${"$"}{#elwood_value}" -ge ${minValueChars} ] || continue
elwood_count=$((elwood_count + 1))
[ -n "$elwood_tool" ] || continue
( LC_ALL=C; case $elwood_value in (*"$elwood_box1"*|*"$elwood_box2"*|*"$elwood_block"*) exit ;; esac
elwood_bytes=${"$"}{#elwood_value}
elwood_digest=$(printf '%s%s' ${salt} "$elwood_value" | "$elwood_tool" $elwood_tool_args 2>/dev/null)
elwood_digest=${"$"}{elwood_digest%  -}; elwood_digest=${"$"}{elwood_digest##* }
case $elwood_digest in (*[!0-9a-f]*) exit ;; esac
[ "${"$"}{#elwood_digest}" -eq ${sha256HexChars} ] && printf '%s;%s\n' "$elwood_bytes" "$elwood_digest" ) 2>/dev/null &
done; wait; printf 'count;%s\n' "$elwood_count")
for elwood_record in $elwood_records; do { printf '\033]${credentialRecordOsc};${nonce};%s\007' "$elwood_record" >/dev/tty; } 2>/dev/null; done
`;
}
