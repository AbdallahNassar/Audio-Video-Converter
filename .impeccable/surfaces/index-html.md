---
version: 1
slug: "index-html"
primary_target: "index.html"
related_targets: []
---

# فيديو الدرس — main screen (index.html)

Scope: the single working screen of the PWA (pick recording → image → title/name → shape → make → save/share), plus loading, progress, done, error, and shared-file states. Mode: Operate. Audience: an older sheikh on an old Android phone, low tech literacy. Job: one lesson recording → MP4 for every platform. Constraints: PRODUCT.md; Arabic RTL; 48px+ targets; works offline after first visit.

User steer (binding): build the Mashrabiya direction with calmer colors as the DARK theme; the LIGHT theme follows the "azan apps" card (green + gold geometric header, white cards) with the make-video button green background and white text. Theme follows the system, with a manual toggle that is remembered.

## Direction contract
- THESIS: The screen is a Cairo mashrabiya window: the work sits in the warm light behind a turned-wood lattice; it refuses the generic white-card converter.
- OWN-WORLD: Dark: deep walnut grounds (#1f1712/#2b2019), muted amber light (#d9a25a) only on live things, warm ivory text. Light: limestone ground, deep mosque green (#145a3a) shell with a quiet gold (#b8913a) rule and geometric lattice header. Reem Kufi for headings and the button, Noto Sans Arabic for everything else.
- STORY: He opens it, sees the preview of his video, taps "اختار التسجيل", types the title (his name and last image are already there), picks the shape, taps "اعمل الفيديو", watches the lattice fill with light, then saves or shares.
- FIRST VIEWPORT: Lattice header with name; live video preview (16:9, or 16:9 + 9:16 side by side) at full width; recording row; image row; title field; shape selector; the big make button reachable without scrolling on 390×844.
- FORM: grounded candidate 3 of 7 (Mashrabiya); seed:cc6db38b63357b12.
- FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
Signature move: progress drawn as mashrabiya lattice cells lighting up one by one as the video is built.
