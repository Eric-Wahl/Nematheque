# Changelog

## 1.2.1 (2027-01-02)

### Added

- Racks can have rows of different lengths: edit a rack and turn off the squares it does not have. They disappear from the rack and nothing can be placed there.

### Updating

Pull the new image and restart. Your racks stay as they are. With the API, send the new `hidden` list each time you edit a rack: without it, every slot is shown again.

A file exported from 1.2.1 with hidden slots does not import on an older version.

## 1.2.0 (2027-01-01)

### Added

- Print history, for those who want it: turn it on in Settings, under Print history. Each logged print is then kept with its date, and can have a title, a description, a link to the model and a failed mark. The weight alone is still enough, and the rest can be filled in later.
- Correcting the weight of a print offers to correct the spool by the same difference. If you weighed the spool after that print, it is left alone unless you say otherwise.
- The history is part of the export, and the API has `GET /api/v1/prints`.
- The empty spool is filled in for many more filaments: when a filament has no weight of its own, the usual one of its brand is suggested.
- Settings links to the website, [nematheque.com](https://nematheque.com), and to the changelog next to the version.

### Fixed

- Doubtful empty spool weights from the catalog are no longer suggested, such as the 250 g that slicers use by default. Weights you typed yourself do not change.
- The empty spool of a 1 kg spool is no longer suggested for a mini or bulk spool of the same filament.

### Updating

Pull the new image and restart. The catalog is corrected at the first start. Logging a print works as before until someone turns the history on.

A file exported from 1.2.0 may not import on an older version.

## 1.1.0 (2027-01-01)

### Added

- Spools show their finish: translucent, silk, metal, marble, sparkle, wood, carbon fiber and glass fiber. Two black spools no longer look the same. Shared images show it too.
- Stats page: weight, length, materials, brands and colors, what is running out or forgotten, and a wheel of the whole collection. In the sidebar on a computer, at the top of Settings on a phone.
- QR labels: print one for a spool or for a whole selection, on a label printer or on A4 and US Letter sheets. Scanning it with a phone opens the spool, ready to log a print.
- NFC tags: write the same link to a blank sticker from Chrome on Android, then tap it instead of scanning.
- A scan or tap opens two panels, Log a print and Weigh. Each user picks in Settings which one comes first.
- Two-factor sign-in with any authenticator app, such as Authy. Each user chooses to turn it on, and gets recovery codes in case they lose their phone.
- Export and import in Settings: one file with your spools, racks and wishlist, plus the filaments an admin added or edited in the catalog. Importing can add to what you have or replace it.
- `GET /api/v1/export`, which also works with a read-only token, for automatic backups.

### Fixed

- On Safari and iPhone, cards could keep the wrong height after switching between list and grid.

### Updating

Pull the new image and restart.

Two-factor sign-in is only offered once `NEMATHEQUE_SECRET_KEY` is set. Generate one with `openssl rand -hex 32`, add it to `.env`, and pass it to the app in `docker-compose.yml` as the current file does.

## 1.0.0 (2026-12-30)

First release.
