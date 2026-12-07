# RelWave design system

RelWave gives the active table, document, query, or diagram the most space. Align names, values, and actions so a user can scan the same column across rows. Use one separator for each meaningful boundary. Reserve elevation for content that floats above the workspace.

## Theme and color

[App.css](src/App.css) owns the palette. Tailwind utilities refer to semantic roles and resolve when the root appearance changes. The existing theme provider supports Light, Dark, and System. Blue, Slate, Green, Purple, Orange, and Rose remain supported. The default blue action fill is distinct from the brighter foreground accent used for readable links. Settings swatches display the foreground accent. The default blue button uses the separate, deeper action-fill role.

| Role                     | Utilities                                                 | Where to use it                                                     |
| ------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------- |
| Workspace and navigation | `bg-background`, `bg-sidebar`                             | Continuous canvas, connection list, and navigation                  |
| Group and overlay        | `bg-card`, `bg-popover`                                   | Related properties, menus, and tooltips                             |
| Text                     | `text-foreground`, `text-muted-foreground`                | Values and labels, followed by secondary details                    |
| Interaction              | `bg-accent`, `bg-selection`, `bg-pressed`                 | Hover, persistent selection, and the moment a control is pressed    |
| Primary action           | `bg-action text-action-foreground`                        | Run Query or Connect                                                |
| Feedback                 | `text-success`, `text-warning`, `text-destructive`        | Pair an icon and a status label such as **Connected** or **Failed** |
| Boundaries               | `border-border`, `border-control-border`, `control-focus` | Pane separators, field edges, and visible keyboard focus            |

Use an underline for selected workspace tabs and a selection surface for appearance options. Keep its focus outline visible when it receives keyboard input. A destructive action pairs `bg-destructive` with `text-destructive-foreground`. Keep the existing confirmation and name the operation in its button label.

## Type and dimensions

The interface uses bundled Geist Variable (100–900), loaded from `public/fonts/geist.ttf` with its SIL license alongside it. Synthetic font weights are disabled. Segoe UI, Arial and sans-serif are intentional fallbacks. Use the system monospace stack for SQL, code, hashes, and aligned database values. Give changing counts tabular numerals. Use sentence case for labels.

| Element                        | Convention                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Page and section headings      | 20–22 px and 14–15 px respectively, medium or semibold                                                            |
| Controls and ordinary UI text  | 13 px (`text-ui`), 20 px line height                                                                              |
| Secondary text and metadata    | 12 px for descriptions and 11 px (`text-metadata`) for short supplementary labels                                 |
| Buttons and single-line fields | 30 px default, 28 px compact, 40 px for an explicitly large button                                                |
| Icons                          | Lucide at 16 px for actions and 14 px for compact indicators. Use existing engine logos for database identity.    |
| Spacing and corners            | Space related items in 4 px increments. Use 4–6 px corners for controls and 8 px for grouped or floating content. |

## Shared components

- Use `Button` for actions, including icon buttons. Supply an accessible name for an icon-only action. A tooltip supplements that name. The root tooltip provider waits 350 ms on first pointer hover.
- Use `Input` and `SelectTrigger` together in a form. Associate labels with fields and identify invalid values with a message. Let wider labels wrap around the control group when space is limited.
- Use Radix tabs for peer views. Keep their active state independent of keyboard focus. Settings choices expose `aria-pressed`, and the selected accent also displays a check.
- Use `Badge` for a short classification. Put long values and explanations in text. Use `Card` for a group that benefits from a boundary. A list of records usually needs only alignment and row separators.
- Keep navigation in its established position across workspaces. Preserve the order used by keyboard shortcuts. Keep frequent actions visible and use the existing contextual menu for secondary actions.
- Use short color transitions for controls. Respect reduced motion and keep the pointer target stationary on hover. Preserve accessible status messages while an operation runs.

## Review a change

Check normal text against its actual background at 4.5:1. Check focus and essential control edges at 3:1. Include hover, selected, pressed, and invalid states in both modes. Try an accent other than Blue. Tab into a selected control and verify that both states remain apparent.

Review the control in its real toolbar or form with a long name and at the smallest supported working size. Scope typography and spacing overrides to the feature that needs them. The shared class merger recognizes `text-ui`, `text-metadata`, `h-control`, and `h-compact` so existing size overrides still apply.

## Approved production foundation

The canonical visual reference is [the approved prototype](UI-enhance/m3-prototype/DESIGN_FREEZE.md). Its approval authorizes implementation, not a new design exploration.

Dark surfaces use chrome/sidebar `#151517`, workspace `#1C1C1F`, inset `#202024`, grid header `#25262B` and overlay `#27272C`. Text uses `#EEEDF0`, secondary `#C0BFC7` and muted `#A5A4AF`. Selection is `#293347`; keyboard focus is `#ADBEED`. Primary buttons use `#4B6096` with `#F5F7FF` text, hover `#556CA4` and pressed `#405383`. Foreground accents use `#9CB8FF` so links remain readable. The blue wave asset is unchanged. Light mode and alternative accent preferences remain functional.

Page headings use 21/28 px, weight 540, −0.35 px tracking. Section headings use 14/20 px and weight 530. Control labels use weight 480. Ordinary database values use the interface family; technical identifiers and timestamps may use monospace. NULL is an upright, muted literal. Boolean and numeric values are not success/error states.

Shared table headers are 39 px and data rows have a 29 px minimum. Feature-level actions may require more height. Dialogs use opaque overlay surfaces and restrained borders; they retain Radix focus management. Native window controls and the command palette retain their existing behavior. Scrollbars keep a 10 px native lane with a 4 px visible thumb and 6 px hover thumb; forced-colors mode restores browser presentation.

The first production batch establishes these tokens and controls. It does not establish visual acceptance of every feature screen. See [implementation status](UI-enhance/production/IMPLEMENTATION.md) for coverage and verification limits.

## Production table workspace

The SQL table viewer uses a continuous workspace with a 180–242 px schema pane, independently scrolling navigation and grid, compact left-aligned Data/Structure tabs, and a persistent pagination footer. The schema pane can collapse without changing the navigation rail. Long identifiers truncate in navigation and remain available through their full title.

The shared `DataTable` exposes an opt-in `workspace` presentation. It uses the existing 39 px header and 29 px row treatments, neutral hover, a selected-row surface and a distinct focused-cell outline. Arrow keys move between cells; Enter opens record details. Numbers align right, NULL remains a muted literal, and ordinary values do not receive semantic status colors. Other shared-table callers retain their existing container behavior.

Structure uses the same surface and typography roles, with real metadata and access to the existing schema-management actions. No new color tokens were introduced. See [table-viewer review evidence](UI-enhance/production/TABLE_VIEWER.md) for browser verification and native-runtime limits.
