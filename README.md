Reference demo: this release was built and validated with a 7-photo reference set of the same person, matching against visible WhatsApp Web photos entirely on the local machine.

# WhatsApp Person Finder

Local Chrome extension + FastAPI backend that scans visible WhatsApp Web images and highlights photos containing the same person as one or more target face photos.

Everything stays on your machine:

- no cloud upload
- no external API calls
- no database
- no authentication

## Demo Screenshots

Reference target set and matching UI:

![WhatsApp Person Finder demo screenshot 1](./1.png)

![WhatsApp Person Finder demo screenshot 2](./2.png)

## What It Does

- scans only visible, already-loaded `<img>` elements in WhatsApp Web
- detects faces in uploaded target photos
- compares detected faces against visible WhatsApp photos
- highlights matches with a strong green border, glow, and badge
- dims unrelated photos
- supports multi-photo target references for better recall
- keeps a legacy whole-image similarity mode for debugging

## Demo Flow

1. Upload several clear photos of the same person.
2. Open WhatsApp Web and navigate to a chat or group with photos visible in the viewport.
3. Click `Find this person in visible photos`.
4. Matching photos stay bright and get a `Person Found` badge.
5. Non-matching photos fade into the background.

## Project Structure

```text
extension/
  manifest.json
  content.js
  popup.html
  popup.js
  styles.css
backend/
  main.py
  services/
    face_service.py
    image_embedding_service.py
    similarity_service.py
  requirements.txt
```

## Requirements

- Chrome browser
- Python 3.10+ recommended
- A local machine that can run InsightFace/ONNX Runtime

## Install Backend

Create a virtual environment and install the backend dependencies:

```bash
cd backend
pip install -r requirements.txt
```

The first run may download InsightFace model files locally.

## Run Backend

Start the API server:

```bash
cd backend
uvicorn main:app --host 127.0.0.1 --port 8000
```

Check health:

```bash
curl http://127.0.0.1:8000/health
```

## Load The Extension

1. Open `chrome://extensions`
2. Enable `Developer mode`
3. Click `Load unpacked`
4. Select the `extension/` folder

## Use It

1. Open WhatsApp Web: `https://web.whatsapp.com/`
2. Open a chat or group with visible photos
3. Open the extension popup
4. Choose `3-5` clear target face photos
5. Leave the mode on `Same person (face recognition)`
6. Click `Find this person in visible photos`
7. Lower the threshold if the match line is too strict
8. Use `Reset highlights`, `Show only matches`, or `Restore all images` as needed

## Visual Result

Matching photos:

- green border
- glow effect
- `Person Found` badge
- remain fully visible

Non-matching photos:

- reduced opacity
- optional grayscale fade
- can be hidden with `Show only matches`

## Console Logging

The extension logs the scan in a readable format, for example:

```text
[WA Vision] Found 6 visible <img> elements on the page.
[WA Vision] NON_MATCH image #1 bestScore=0.10 faces=1
[WA Vision] MATCH image #2 personFound=true faces=2 bestScore=0.59
[WA Vision] MATCH image #4 personFound=true faces=2 bestScore=0.67
[WA Vision] MATCH image #6 personFound=true faces=2 bestScore=0.58
[WA Vision] Scan finished. Processed 6 new visible images, 3 matches.
```

## Backend API

`POST /target`

- receives a batch of target face photos
- detects faces
- stores the target face embeddings in memory

`POST /compare`

- receives a candidate image
- detects faces
- compares each face to all target embeddings
- returns:

```json
{
  "isMatch": true,
  "bestScore": 0.81,
  "facesDetected": 2
}
```

`GET /health`

- reports backend status and target state

## Known Limitations

- Works only on visible WhatsApp Web images already loaded in the browser
- Faces that are blurry, tiny, sideways, or heavily occluded may fail
- Children aging or major appearance changes can reduce accuracy
- More reference photos usually improve recall
- The first startup may take time while InsightFace model files download
- Scrolling loads more images dynamically, so re-scan after moving through the chat
- Some WhatsApp thumbnails or unreadable previews may be skipped

## Notes For Public Release

- The backend is intentionally in-memory only
- The project is local-only and privacy-preserving by design
- Console warnings from WhatsApp itself may still appear in DevTools and are unrelated to the extension

## Development

If you change the extension, reload it in `chrome://extensions`.
If you change the backend, restart `uvicorn`.
