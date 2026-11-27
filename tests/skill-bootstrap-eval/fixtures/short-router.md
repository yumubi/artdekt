---
name: using-artdekt
description: Use when choosing a Artdekt workflow for a task.
---

# Artdekt workflows

Load the matching skill for the task's current stage:

- New features or behavior changes: `artdekt:brainstorming` before implementation.
- Approved designs ready to implement or resume: `artdekt:executing-specs`.
- Bugs or unexpected behavior: `artdekt:systematic-debugging` before fixing.
- Implementation: `artdekt:test-driven-development`.
- Visible UI changed: `artdekt:verifying-ui` before reporting completion.
- Visual comparisons, mockups or shared design documents: `artdekt:artifacts`.

When your human partner says to skip discussion and code, proceed under TDD.
Ordinary questions and read-only checks can be answered directly.
Use project-specific skills at their relevant step and honor your human
partner's explicit instructions.

Before claiming a fix, passing checks or completion, run the relevant
verification in this session and report what it showed.
