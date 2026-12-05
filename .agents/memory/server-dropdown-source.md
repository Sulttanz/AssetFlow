---
name: Server dropdown source of truth
description: Why server forms and APIs must read infrastructure choices only from System Dropdowns
---
Server Purpose, OS Platform, CI type, offline reason and backup method choices come only from System Dropdowns. Built-in defaults are seeded/merged there at startup without overwriting admin edits; forms and APIs must not add hardcoded fallback lists.
**Why:** a client-side fallback list showed built-in purposes while System Dropdowns looked empty, so admins could not manage what users saw.
**How to apply:** add new defaults to the shared built-in dropdown definitions, never to a form; keep a record's existing legacy value visible when editing.
