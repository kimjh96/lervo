# Real-app shots of the ADE design system move

This record belongs to [ADR-0742](0742-move-the-ade-design-system-into-design-tokens-and-ui-packages.md), "Verification". It shows that the ADE looked the same before and after the design system moved into `@lervo/design-tokens` and `@lervo/ui`.

## Method

Taken 2026-12-08 (pli_0084001f), in the ADE window at 1280 by 800 points: one debug shell build, whose `src-tauri` and session host the move left unchanged, served the interface of `0a581b90e`, just before #1343, then that of `f929eabe3` on `main`, over one scripted interface core, in light and in dark. One script opened four states in each window: the sidebar with three agents, a conversation, and the composer; the hire menu; the hire sheet; and the hire sheet with the text caret hidden. The core advertises no agent commands, so the script first put the agents, four roles, and `agents.list` and `role.add` in the page's stores.

## What told the interfaces apart

Before its first shot, each window recorded the working directory of the server on port 1420 and, from the page, the source path of every stylesheet Vite injected and the CSS-module class names in the DOM. The `0a581b90e` windows took `Button.module.css` from `apps/ade/src/ui/`, with 28 stylesheets from there and none from `packages/ui/`. The `f929eabe3` windows took it from `packages/ui/src/Button/`, with 29 from `packages/ui/` and none from `apps/ade/src/ui/`. The 80 class names hash to `f47f6fc2` before and `aba14d6e` after, and the composer's moved `InputCard` reads `_card_1kq30_4` before and `_card_1p7e9_4` after. As a control, each commit was served again in light, and every value matched its first window.

## Results

Seven of the eight pairs match pixel for pixel, the hire sheet without its caret in both modes included. In the light hire sheet with its caret, pixels differ by at most 6 of 255, all in the sidebar under the sheet's blurred backdrop, where the desktop shows through; the two windows of `f929eabe3` differ there too, by 1. It replaces the run of 2026-12-07 (pli_8736f4f3), which recorded nothing that told the interfaces apart.
