# Security Policy

SmartUPI processes payment orders, encrypted gateway credentials, and signed webhooks. Security reports are taken seriously and handled promptly.

## Supported versions

| Version | Supported |
| ------- | --------- |
| `1.0.x` | Yes       |
| `< 1.0` | No        |

## Reporting a vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

Instead, report privately through **GitHub Security Advisories**:

1. Open the repository's **Security** tab on GitHub.
2. Click **Advisories → Report a vulnerability**.
3. Include:
   - A clear description of the issue and its potential impact.
   - Steps to reproduce or a minimal proof of concept.
   - Any affected files, endpoints, or configuration.

If private vulnerability reporting is not enabled on the repository, please reach out to the maintainer (`@manishtiwari2`) via GitHub before disclosing details publicly.

We aim to acknowledge reports within **48 hours** and provide a status update or remediation plan within **7 days**.

## Scope

In scope:

- Payment state bypasses (double-pay, amount tampering, UTR reuse, late/cancelled order transitions, refund cap bypasses)
- Authentication, session, 2FA, RBAC, or multi-tenant merchant isolation issues
- Credential/secret exposure or encryption weaknesses
- Webhook SSRF guard bypasses or signature verification flaws
- Injection, XSS, CSRF, or CSP bypasses in `apps/web` or `apps/api`

Out of scope:

- Issues requiring an already-compromised server host, database, or `CREDENTIALS_ENCRYPTION_KEY`
- Bugs in third-party payment providers themselves (report those directly to PhonePe, Paytm, Razorpay, or Cashfree)
- Denial-of-service reports without a realistic amplification vector or missing rate-limit bypass
- Missing production configuration warnings when deployed contrary to [docs/deploy.md](docs/deploy.md) (e.g. omitting `TRUST_PROXY` or running without HTTPS)

## Security practices in SmartUPI

- **Non-custodial:** SmartUPI never holds merchant funds.
- **Encrypted secrets:** gateway credentials and webhook signing secrets are AES-256-GCM encrypted; API secrets, session tokens, and one-time links are stored as SHA-256 hashes only.
- **SSRF protection:** webhook delivery resolves DNS at send time, enforces HTTPS on port 443 in production, blocks private/loopback/link-local/metadata IP ranges, and disables redirects.
- **Strict verification:** gateway callbacks are constant-time verified and always cross-checked against the provider's status API before marking an order paid.
