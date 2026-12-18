//! «لا تحفظ ما يشبه مفتاحًا سريًا» (IMP-10, experimental, off by default).
//!
//! Recognises a few secrets by shapes that ordinary text practically never
//! has: a PEM private-key header, and four token prefixes with the length
//! that follows them. A copy that holds one is not captured at all — the
//! simplest rule, and the one that keeps the secret off the disk. Anything
//! that merely looks technical (a hash, a UUID, a long word) is not a secret
//! here: a false alarm loses an ordinary copy without a word.
//!
//! 4.1 widens it to more shapes as plain as those: other services' access
//! tokens (GitHub's other kinds, GitLab, Slack, Stripe, Google, npm,
//! Hugging Face), a JSON Web Token, and a link that carries a password
//! («postgres://user:pass@host»). Each is held to made-up examples that must
//! be caught and ordinary ones that must not, and an ordinary corpus measures
//! the false alarms (`tests`). Placeholders a document writes in a link's
//! password («password», «<pass>», «${PASS}», «****») are not secrets.

/// Whether `text` holds something shaped like a secret.
pub fn looks_like_secret(text: &str) -> bool {
    has_private_key(text)
        || text.split(|c: char| !is_token_char(c)).any(is_token)
        || text
            .split(is_piece_break)
            .any(|piece| is_jwt(piece) || has_credentials(piece))
}

/// What ends a piece of text a JWT or a link is looked for in.
fn is_piece_break(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '"' | '\'' | '`' | '<' | '>' | '(' | ')' | '[' | ']' | '{' | '}' | ',' | ';'
        )
}

fn is_base64url(part: &str) -> bool {
    part.chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// A JSON Web Token: three base64url parts, the first two JSON objects
/// («eyJ» is `{"` encoded), the signature long enough to be one.
fn is_jwt(piece: &str) -> bool {
    let mut parts = piece.split('.');
    let (Some(head), Some(body), Some(sig), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    head.starts_with("eyJ")
        && body.starts_with("eyJ")
        && head.len() >= 10
        && body.len() >= 10
        && sig.len() >= 16
        && [head, body, sig].into_iter().all(is_base64url)
}

/// A link whose user part carries a password: `scheme://user:pass@host`.
fn has_credentials(piece: &str) -> bool {
    piece.match_indices("://").any(|(at, sep)| {
        let scheme = &piece[..at];
        let scheme_ok = scheme
            .chars()
            .last()
            .is_some_and(|c| c.is_ascii_alphanumeric());
        let rest = &piece[at + sep.len()..];
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        let Some((userinfo, host)) = authority.rsplit_once('@') else {
            return false;
        };
        let Some((_, password)) = userinfo.split_once(':') else {
            return false;
        };
        scheme_ok && !host.is_empty() && !is_placeholder(password)
    })
}

/// A password a document writes for the reader to fill in.
fn is_placeholder(password: &str) -> bool {
    let lower = password.to_ascii_lowercase();
    password.is_empty()
        || password.starts_with(['$', '<', '{', '[', '%'])
        || matches!(
            lower.as_str(),
            "password" | "pass" | "passwd" | "pwd" | "secret" | "changeme" | "yourpassword"
        )
        || password
            .chars()
            .all(|c| c == password.chars().next().unwrap_or('*'))
}

/// `-----BEGIN … PRIVATE KEY-----`: RSA, EC, OpenSSH, PKCS#8, encrypted —
/// and `-----BEGIN PGP PRIVATE KEY BLOCK-----`.
fn has_private_key(text: &str) -> bool {
    text.match_indices("-----BEGIN ").any(|(at, begin)| {
        let rest = &text[at + begin.len()..];
        rest.find("-----").is_some_and(|end| {
            let header = &rest[..end];
            !header.contains('\n')
                && (header.ends_with("PRIVATE KEY") || header.ends_with("PRIVATE KEY BLOCK"))
        })
    })
}

fn is_token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// One word, bounded by anything that cannot be part of a token.
fn is_token(word: &str) -> bool {
    let tail = |prefix: &str| word.strip_prefix(prefix);
    let alnum = |rest: &str| rest.chars().all(|c| c.is_ascii_alphanumeric());
    let has_digit = |rest: &str| rest.chars().any(|c| c.is_ascii_digit());
    // GitHub tokens: personal (ghp_), OAuth (gho_), user-to-server (ghu_),
    // server-to-server (ghs_), refresh (ghr_) — the prefix and 36 more.
    for prefix in ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"] {
        if let Some(rest) = tail(prefix) {
            return rest.len() >= 36 && alnum(rest);
        }
    }
    // GitLab personal access token.
    if let Some(rest) = tail("glpat-") {
        return rest.len() >= 20 && is_base64url(rest) && has_digit(rest);
    }
    // Slack: bot, user, app, refresh and legacy tokens, digits and letters
    // in hyphenated runs.
    for prefix in ["xoxb-", "xoxp-", "xoxa-", "xoxr-", "xoxs-", "xoxe-"] {
        if let Some(rest) = tail(prefix) {
            return rest.len() >= 20 && has_digit(rest) && is_base64url(rest);
        }
    }
    // Stripe secret and restricted keys, live and test.
    for prefix in ["sk_live_", "rk_live_", "sk_test_", "rk_test_"] {
        if let Some(rest) = tail(prefix) {
            return rest.len() >= 24 && alnum(rest) && has_digit(rest);
        }
    }
    // Google API key: AIza and exactly 35 more.
    if let Some(rest) = tail("AIza") {
        return rest.len() == 35 && is_base64url(rest);
    }
    // npm access token: npm_ and 36 more.
    if let Some(rest) = tail("npm_") {
        return rest.len() >= 36 && alnum(rest) && has_digit(rest);
    }
    // Hugging Face access token: hf_ and 34 or more letters.
    if let Some(rest) = tail("hf_") {
        return rest.len() >= 34 && alnum(rest) && rest.chars().any(|c| c.is_ascii_uppercase());
    }
    // GitHub fine-grained token.
    if let Some(rest) = tail("github_pat_") {
        return rest.len() >= 22 && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    }
    // AWS access key id: AKIA (long-term) or ASIA (temporary) and exactly
    // 16 upper-case letters or digits.
    if let Some(rest) = tail("AKIA").or_else(|| tail("ASIA")) {
        return rest.len() == 16
            && rest
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit());
    }
    // API keys of the sk- family (sk-…, sk-proj-…, sk-ant-api03-…): one run
    // of 20 or more letters and digits, with a digit in it. Words joined by
    // hyphens («sk-2026-quarterly-planning…») have no such run.
    if let Some(rest) = tail("sk-") {
        return rest.split('-').any(|run| {
            run.len() >= 20
                && run.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                && run.chars().any(|c| c.is_ascii_digit())
        });
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    // Synthetic shapes only: none of these is a real credential.
    const GHP: &str = "ghp_0123456789abcdefABCDEF0123456789abcd";

    #[test]
    fn the_shapes_it_knows() {
        assert!(looks_like_secret(GHP));
        assert!(looks_like_secret(&format!("token: {GHP}\n")));
        assert!(looks_like_secret(
            "github_pat_11ABCDEFG0123456789_abcdefghijklmnop"
        ));
        assert!(looks_like_secret(
            "aws_access_key_id = AKIAABCDEFGHIJ012345"
        ));
        assert!(looks_like_secret(
            "OPENAI_KEY=sk-proj-abcDEF0123456789ghijKLMN"
        ));
        assert!(looks_like_secret("sk-ant-api03-abcdefghij0123456789"));
        assert!(looks_like_secret(
            "-----BEGIN RSA PRIVATE KEY-----\nMIIEow…\n-----END RSA PRIVATE KEY-----"
        ));
        assert!(looks_like_secret("-----BEGIN OPENSSH PRIVATE KEY-----"));
        assert!(looks_like_secret("-----BEGIN ENCRYPTED PRIVATE KEY-----"));
        // Review 2026-10-22.
        assert!(looks_like_secret("-----BEGIN PGP PRIVATE KEY BLOCK-----"));
        assert!(
            looks_like_secret("aws_access_key_id = ASIAABCDEFGHIJ012345"),
            "temporary AWS keys"
        );
    }

    /// A made-up body of `len` letters and digits, built when the test runs
    /// so that no token-shaped string sits in the source.
    fn body(len: usize) -> String {
        const SET: &[u8] = b"aB3dE5gH7jK9mN1pQ2sT4vW6yZ8";
        (0..len)
            .map(|i| SET[(i * 7 + 3) % SET.len()] as char)
            .collect()
    }

    fn token(prefix: &str, len: usize) -> String {
        format!("{prefix}{}", body(len))
    }

    /// The new shapes (4.1): each catches its made-up examples, and leaves
    /// its look-alikes alone.
    #[test]
    fn the_new_shapes_and_their_look_alikes() {
        let jwt = format!(
            "{}.{}.{}",
            ["ey", "JhbGciOiJIUzI1NiJ9"].concat(),
            ["ey", "JzdWIiOiIxMjM0NTY3ODkwIn0"].concat(),
            body(43)
        );
        let vectors: Vec<(&str, Vec<String>, Vec<String>)> = vec![
            (
                "github",
                vec![
                    token("gho_", 36),
                    token("ghs_", 36),
                    format!("ghu_{}", body(40)),
                ],
                vec!["gho_short".into(), "ghs_ is a prefix".into()],
            ),
            (
                "gitlab",
                vec![
                    token("glpat-", 20),
                    format!("TOKEN={}", token("glpat-", 26)),
                ],
                vec![
                    "glpat-short".into(),
                    ["glpat", "-is-how-gitlab-tokens-begin"].concat(),
                ],
            ),
            (
                "slack",
                vec![
                    format!(
                        "{}{}-{}-{}",
                        "xox",
                        "b-123456789012",
                        "1234567890123",
                        body(24)
                    ),
                    format!("{}{}", "xoxp-", "1234-5678-91011-abcdef1234567890"),
                ],
                vec![
                    "xoxb-".into(),
                    "xoxo-hugs-and-kisses-forever-and-ever".into(),
                ],
            ),
            (
                "stripe",
                vec![
                    token(&["sk", "_live_"].concat(), 24),
                    token(&["rk", "_test_"].concat(), 30),
                ],
                vec![
                    "sk_live_ is the prefix".into(),
                    ["sk", "_test_", "abcdefghijklmnopqrstuvwx"].concat(),
                ],
            ),
            (
                "google",
                vec![
                    token(&["AI", "za"].concat(), 35),
                    format!("key={}&q=1", token(&["AI", "za"].concat(), 35)),
                ],
                vec![
                    token(&["AI", "za"].concat(), 34),
                    "AIzawa is a surname".into(),
                ],
            ),
            (
                "npm",
                vec![token("npm_", 36)],
                vec![
                    "npm_config_registry".into(),
                    "npm_package_version_number_for_release".into(),
                ],
            ),
            (
                "huggingface",
                vec![token("hf_", 34)],
                vec![
                    "hf_hub_download_function_for_models".into(),
                    "hf_short".into(),
                ],
            ),
            (
                "jwt",
                vec![jwt.clone(), format!("Authorization: Bearer {jwt}")],
                vec![
                    "eyJhbGciOiJ.short.sig".into(),
                    "version.1.2.3".into(),
                    "www.example.com".into(),
                ],
            ),
            (
                "connection",
                vec![
                    format!("postgres://app:{}@db.example.com:5432/main", body(12)),
                    format!("mongodb+srv://admin:{}@cluster0.example.net/test", body(16)),
                    format!("redis://:{}@cache.example.com:6379", body(10)),
                    format!("DATABASE_URL=\"mysql://root:{}@localhost/app\"", body(9)),
                    format!("https://bob:{}@example.com/private", body(11)),
                ],
                vec![
                    "postgres://user:password@localhost:5432/db".into(),
                    "postgres://user:${DB_PASSWORD}@localhost/db".into(),
                    "mysql://root:<password>@localhost/app".into(),
                    "redis://:****@cache:6379".into(),
                    "https://git@github.com/example/repo.git".into(),
                    "https://medium.com/@writer/a-story-1234".into(),
                    "mailto:someone@example.com".into(),
                    "postgres://localhost/db".into(),
                ],
            ),
        ];
        for (name, sensitive, ordinary) in &vectors {
            assert!(!sensitive.is_empty() && ordinary.len() >= 2, "{name}");
            for text in sensitive {
                assert!(looks_like_secret(text), "{name} missed: {text}");
            }
            for text in ordinary {
                assert!(!looks_like_secret(text), "{name} false alarm: {text}");
            }
        }
    }

    /// The false alarms, measured over ordinary copies of every kind a user
    /// makes: none may be taken for a secret (4.1).
    #[test]
    fn false_alarms_over_an_ordinary_corpus() {
        let corpus = [
            "الاجتماع يوم الأحد الساعة 10 صباحًا في القاعة ٣",
            "قال الشاعر: وَمَا نَيْلُ المَطَالِبِ بِالتَّمَنِّي",
            "Meeting notes: ship v2.4.1 on Thursday, ping @design",
            "https://www.google.com/search?q=raff+clipboard&hl=ar",
            "https://github.com/iSltanX/Raff/pull/42#issuecomment-123456",
            "git clone git@github.com:example/repo.git",
            "ssh deploy@203.0.113.10 -p 2222",
            "SELECT * FROM users WHERE email = 'a@example.com';",
            "const token = process.env.API_TOKEN ?? '';",
            "export DATABASE_URL=postgres://localhost:5432/dev",
            "rgb(12, 34, 56) #1a2b3c hsl(210, 50%, 40%)",
            "/Users/someone/Library/Application Support/Raff/history.json",
            "sha256: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            "UUID 550e8400-e29b-41d4-a716-446655440000",
            "rack-queue-temporary-2026-12-18-notes-for-review",
            "pip install huggingface_hub==0.24.0 && npm_config_cache=/tmp npm ci",
            "eyJ is how base64 JSON begins; see RFC 7519.",
            "Version 1.2.3.4567.89 build 20261218",
            "الرابط: https://example.com/ar/مقالة?ref=raff",
            "phone +966 50 123 4567, ext. 89",
            "AKIA… is the start of an AWS key id",
            "slack://channel?team=T123&id=C456",
            "ftp://ftp.example.com/pub/file.txt",
            "user:pass is how basic auth is written",
            "Copyright © 2026 رفّ. All rights reserved.",
        ];
        let flagged: Vec<_> = corpus
            .iter()
            .filter(|text| looks_like_secret(text))
            .collect();
        assert!(
            flagged.is_empty(),
            "false alarms {}/{}: {flagged:?}",
            flagged.len(),
            corpus.len()
        );
    }

    #[test]
    fn ordinary_text_is_not_a_secret() {
        for text in [
            "الاجتماع يوم الأحد الساعة ١٠ ص",
            "ghp_short",
            "ghp_0123456789abcdefABCDEF0123456789abc!", // 35 before the bang
            "AKIA is how AWS keys start",
            "AKIAABCDEFGHIJ0123456", // 17 after the prefix
            "akiaabcdefghij012345",  // lower case
            "sk-learn is a library",
            "risk-assessment-for-the-whole-quarter-2026",
            "task-0123456789abcdefghijk",
            "sk-abcdefghijklmnopqrstuvwxyz", // no digit: a long word
            "-----BEGIN PUBLIC KEY-----",
            "-----BEGIN CERTIFICATE-----",
            "550e8400-e29b-41d4-a716-446655440000",
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            // Review 2026-10-22: words joined by hyphens are not a key.
            "sk-2026-quarterly-planning-meeting-notes",
            "sk-hynix-2024-annual-report-final",
            "https://github.com/iSltanX/Raff/releases/latest",
        ] {
            assert!(!looks_like_secret(text), "{text}");
        }
    }
}
