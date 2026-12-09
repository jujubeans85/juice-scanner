# JUICE SCANNER

Standalone screenshot OCR and recording-link scanner. Build with Python 3, Pillow and Node.js 22. Run `python scripts/build.py` followed by `node --test scripts/*.test.mjs`. Serve `dist/` on HTTPS. The included GitHub Pages workflow builds, tests and deploys pushes to main. Select GitHub Actions as the Pages source if the repository requires it.

Copy TXT exports direct recording URLs in play order. Generate Command offers Current (Documents/CRATE/WAV) or External device (choose a folder using pickFolder in a-Shell), then copies a WAV batch for a-Shell with yt-dlp and ffmpeg installed. The browser never executes the command. Add to Home Screen uses the install prompt where available and shows Safari's installation steps on iOS.

The public build includes sample and verified recordings. Import a personal catalogue under Offline catalogue to reuse additional links on this device. New online matches depend on third-party services and browser cross-origin support.
