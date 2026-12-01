# Momo Interior — Client Intake (iPad prototype)

A single-device web app for in-meeting client briefing. The designer keeps it on an iPad, hands the iPad to the client during the meeting, then unlocks designer notes with a PIN after the client hands it back.

This is a front-end prototype. Host the folder on a private `https://` URL (or your own local HTTPS). Opening the file as `file://` can break Add to Home Screen, the share sheet, and stored PDFs.

## Add to Home Screen (PWA)

On the iPad, open the private HTTPS link in Safari, then Share → Add to Home Screen. The app uses `manifest.webmanifest` and `apple-mobile-web-app-capable` so it can run full screen.

A service worker (`sw.js`) caches the app shell on first successful load: `index.html`, the manifest, icons, `robots.txt`, and a local copy of jsPDF 2.5.2 in `vendor/jspdf.umd.min.js` (not loaded from a CDN). After that, the Home Screen app should open and export PDFs with no internet. Open the app once while online so the cache can fill. A new version of the files will be picked up the next time the iPad is online.

## First-run PIN and per-device Settings

There is no built-in PIN and no built-in receiving email. The first time the app is opened on a device, it asks the designer to set a 4-digit PIN and confirm it. Each colleague should do this on their own iPad.

Settings (behind the PIN) let that person:

- enter or change the receiving email used to prefill Mail / a mailto draft
- change the PIN

PIN and email are stored only in this iPad’s `localStorage` (`momo-intake-settings-v1`). Starting a new client clears the form, not the PIN, email, or saved PDFs. This PIN is a casual lock so a client cannot casually open designer notes. It is not strong security.

## Save — choose every time

In designer review, **Save** always opens a choice menu with three options and nothing pre-selected or remembered:

1. **Email PDF** — builds the brief with jsPDF, then tries the Web Share API with the PDF attached (`navigator.canShare({ files })` / `navigator.share({ files })`) so the iOS share sheet opens and Mail can be chosen with the file already attached. The receiving email is included in the share text. iOS usually cannot prefill the Mail To: field when sharing a file.
2. **Save in app** — stores the PDF in IndexedDB on this iPad, labelled with the client name and date.
3. **Both** — stores it in the app, then opens the share / email flow.

Cancel dismisses the menu. The last choice is never stored. If Email or Both is chosen and no receiving email is set yet, the app prompts for one, saves it on this device, then continues.

If the share sheet is unavailable (desktop browsers, some WebViews), the app downloads the PDF and opens a `mailto:` draft with the address prefilled when one is set. **A mailto link cannot attach files** — the PDF must be attached by hand.

Print / system PDF remains as a secondary path (on iPad: Share or Print, then Save as PDF).

## Saved PDFs

A PIN-protected **Saved PDFs** screen lists briefs stored on this iPad. You can open, re-share / email, or delete them.

**Important:** iOS may evict website storage (including IndexedDB and `localStorage`) if a Home Screen web app sits unused for weeks. An emailed copy is the safe backup. Do not rely on in-app PDFs as the only archive.

## Automatic email (disabled stub)

`CONFIG.AUTO_EMAIL` is a disabled-by-default stub. Do not turn it on in the copy colleagues install, and never put API secrets in `index.html`.

A real automatic send would stay reasonably lightweight if a small private relay (for example a serverless function) called a transactional provider such as Resend, or if EmailJS were wired from a server-side template. That would need:

- an account with the provider
- an API key stored only on the server
- a verified sending domain
- a modest monthly cost (provider free tiers vary; a simple relay is usually cheap at this volume)

This prototype does not sign up for any of those services.

## JSON backup and reset

Designer review can export or import a JSON backup of the current form (answers and designer notes). “Start new client” clears only the current brief after a confirmation.

## Private use

Share the HTTPS link only with colleagues who should have the app. Each device is independent: its own PIN, email, and saved PDF list.


## Hosted link

Live app (HTTPS): https://sbch92-ops.github.io/29ef7f3286ff297fce71bffd1a71868f/

This is GitHub Pages from a **public** repository, `https://github.com/sbch92-ops/29ef7f3286ff297fce71bffd1a71868f`. The free GitHub plan cannot publish Pages from a private repo (that was tried first and rejected). The path is unguessable and the pages have a `noindex` meta tag plus `robots.txt` `Disallow: /`, but this is not access control:

- Anyone with the URL can open the app
- The public GitHub profile can list the repository
- Search engines are asked not to index it, which they may or may not honour
- PIN and receiving email are not in the repo; each iPad stores its own in local storage

Share the URL only with colleagues who should use the app.


## Photos, scan and annotation (designer mode)

On the Layout and flow section, the Property section, and each room brief, the designer can:

- **Select from photo** — opens the iPad Photo Library (`accept="image/*"`, no `capture`, multiple photos allowed).
- **Take photo** — opens the camera (`capture="environment"`).
- Attach each photo with a thumbnail, caption and remove control. The original is kept at high quality. Only if a photo is extremely large is the long edge capped at 3000px, at JPEG quality 0.92, and the app says so.
- **Scan** — auto-detects the page’s four corners (or you drag them, with a magnifier loupe), then warps the photo to a straight, top-down view at full resolution. An optional Enhance toggle increases contrast and whitening. The straightened image becomes the working copy; Revert to original is available. Detection is a small built-in routine (grayscale, blur, Sobel/Canny-style edges, largest quadrilateral) and works offline. OpenCV.js is not used.
- **Annotate** — a full-screen canvas over the photo for Apple Pencil or finger. Pen colours red, black and blue; three stroke widths; eraser; undo; clear; done. Strokes use Pointer Events with pressure. `touch-action: none` is set on the canvas. If a pencil (`pointerType: "pen"`) is detected, touch is ignored for drawing (palm rejection) and two fingers pan or zoom.
- **Sketch / notes** — a blank drawing pad on every section (and each room), same tools, drawn at device pixel ratio so it stays sharp.

Attachments and strokes are stored in IndexedDB with the current brief (not in `localStorage`). They survive a reload and are cleared by **Start new client**. They are flattened (photo + strokes, or the scanned image + strokes) into the jsPDF brief for all three Save options, including PDFs saved in the app.

To pick up this update on an iPad that already has the Home Screen app, open it once while online so the service worker can refresh its cache (`momo-intake-offline-v2`, which now also stores `media.js`). After that, offline open and PDF export still work with no internet.
