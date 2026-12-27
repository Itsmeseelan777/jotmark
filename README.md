# Jotmark

A zero-backend, installable Markdown note web app backed directly by your personal **secret GitHub Gist**.

## Two-Mode Design

1. **Browser Mode (Setup & Install Guide only):**
   When opened in a regular mobile or desktop browser tab, Jotmark removes the capture app from the DOM completely. It guides you through creating a personal secret Gist, creating a Gist-only GitHub token, and installing Jotmark as a local web app. No token or note inputs appear in browser mode.

2. **Installed Local App Mode (One-time connect → Instant capture):**
   When launched from your Home Screen, Dock, or Apps menu (`display-mode: standalone` / `navigator.standalone`), Jotmark asks once for your secret Gist URL and Gist-only token (stored strictly in on-device `localStorage`). Every launch after that opens straight into an auto-focused Markdown capture canvas that saves notes as timestamped `.md` files in your secret Gist.

## Features

- Instant auto-focused Markdown capture on every open (and return when enabled)
- Live sanitized Markdown preview (native Sanitizer API with lazy DOMPurify fallback)
- Interactive task-list checkboxes (`- [ ]`), auto-detected `#tags`, and Write / Split / Preview modes (`Cmd/Ctrl+E`)
- `Cmd/Ctrl+Enter` save, `Alt+N` new capture, `/` search
- Offline sync queue when disconnected
- Light / dark / system color-scheme support

> **Privacy note:** GitHub *secret* Gists are unlisted (not indexed or shown on your profile), not password-protected. Use Jotmark for notes and ideas—never passwords or API keys.

## Local Development

```bash
npm ci
npm run dev
```

To build for production or preview the built output:

```bash
npm run build
npm start
```
