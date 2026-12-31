# Sign-up and password emails

Catalyst sends these. Paste them in the console: **Cloud Scale → Authentication → Email Templates**.

| Console tab | File | Subject |
|---|---|---|
| Email Verification (sign-up / invite) | `email-verification.html` | `Welcome to Room Booking: set your password` |
| Password Reset | `password-reset.html` | `Reset your Room Booking password` |

On each tab: **Edit** → paste the subject → switch the body to HTML / paste the file's HTML → check **Preview** → **Save**.

- Placeholders Catalyst fills in: `%LINK%` (the set-password / reset link) and `%EMAIL%`. `%APP_NAME%` is not used because it shows the client folder name ("client").
- The logo is loaded from the Development site (`/app/logo-email.png`). After moving to Production, change the image URL to the Production domain.
