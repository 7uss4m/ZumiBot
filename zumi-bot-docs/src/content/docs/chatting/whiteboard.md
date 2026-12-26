---
title: Whiteboard
description: Sketch diagrams, flows, and UI wireframes in a chat's side panel, send them to an agent, apply agent drawings back to the board, and turn UI screens into Mini-Apps.
sidebar:
  order: 19
---

Every chat has a shared **Whiteboard** in its right side panel. Sketch boxes, arrows, notes, and UI screens instead of describing a layout or architecture in paragraphs. The agent reads your diagram as structured shapes and connections, can draw back onto the board, and can turn any UI screen into a live Mini-App in one click.

## Open and draw

1. Open the chat's right side panel and choose **Open Whiteboard**. If the chat already has shapes on its board, the shape count shows beside the row.

2. Add shapes from the toolbar: **Box**, **Ellipse**, **Diamond**, **Note**, **Text**, or **UI screen**. Each shape lands in the center of your current view on a 10 px grid.

3. Drag a shape to move it, or select it and drag its corners to resize it. Double-click a shape (or long-press on a phone) to edit its label.

4. Connect shapes with arrows by dragging from any handle on the edge of one shape to a handle on another. Double-click an arrow to add or edit its label.

5. Pick one of the six color swatches to set the active color or recolor your selected shapes. Use **Delete**, **Undo**, **Redo**, **Fit**, and **Clear** (with a confirmation click) from the toolbar.

Your board saves automatically shortly after each edit, persists across reloads, and stays in sync across open tabs.

## Send to an agent and apply replies

1. Type an optional note in the field at the bottom of the panel (for example, "Check this auth flow for gaps" or "Propose a cleaner layout").

2. Choose **Send to agent**. ZumiBot sends an outline and the board's exact structure to the agent. In the chat, your message shows your note with a **Whiteboard** attachment above it. Click the attachment to see the sketch as you sent it.

3. When an agent replies with a whiteboard diagram, the message shows a compact preview card with the shape count, **Show JSON**, and **Apply to board**.

4. Choose **Apply to board** to merge the agent's shapes and arrows into your board by id and open the Whiteboard panel. Agents never modify your board without you clicking **Apply to board**.

## Turn a UI screen into a Mini-App

1. Add a **UI screen** shape, label it with the screen's title, and place boxes, text, or notes inside its bounds to represent controls and sections.

2. Select that single **UI screen** shape. **Make Mini-App** appears in the toolbar.

3. Choose **Make Mini-App** to ask the agent to build an interactive Mini-App matching that screen's layout and labels.

## Tips and limits

- **Limits**: a board holds up to 300 shapes and 500 arrows (256 KiB JSON limit), and labels are capped at 500 characters. Undo history keeps up to 100 steps.
- **Phones and touch screens**: the whiteboard opens as a full-screen sheet where you can pan and pinch-zoom by touch and long-press a shape or arrow label to edit it.
- **Safety**: whiteboard blocks from agents are parsed strictly as JSON and never run as code. Read-only, archived, or forwarded messages show the plain JSON block instead of an apply card.
- **Backups and deletion**: whiteboards are included in backups and removed when you delete their chat.

## Related

- [Live Mini-Apps](/chatting/mini-apps/)
- [Chats and the message box](/chatting/chats-and-composer/)
