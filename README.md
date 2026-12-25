# Dëgjo e shkruaj

A player for people who transcribe recordings, entirely in Albanian. It runs in the browser: no server, no build step, no outside services, no analytics.

- Skip 1, 2, 5, 10 or 30 seconds back and forward
- Go to an exact time, down to hundredths of a second (minute 10, second 23,5)
- Speeds 0,5 to 1,5 as buttons, and steps of 0,01 with − and +
- Opens a recording by drag and drop or from the computer, and remembers where it was left
- Works beside Word: the keyboard's music keys, and a small window that stays on top (Chrome and Edge)
- Goes back a little after each stop, stops by itself to give time to type, repeats a part, marks places with notes, plays louder than the recording
- A guide in Albanian under **Udhëzuesi**

## Privacy

The recording is read on the person's own computer and never uploaded. The page's security policy (`connect-src 'none'` in `index.html`) blocks it from sending data anywhere. The browser remembers only the file name, the last position and the notes.

## Publishing with GitHub Pages

Settings > Pages > Build and deployment > Source: **Deploy from a branch** > Branch: **main**, folder **/ (root)** > Save.

For an own address, add it under **Custom domain** on the same page, and add a CNAME record for the subdomain that points to `rrjeti.github.io`.

After changing `style.css` or a script, raise the `?v=` number next to it in `index.html`, so browsers fetch the new version at once.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The page and the guide |
| `style.css` | The look |
| `app.js` | The player and its commands |
| `mp3.js` | Exact jumps in long and variable-bitrate MP3 files |
| `wave.js` | The strip of sound around the current place |
| `fonts/` | Atkinson Hyperlegible Next, SIL Open Font License |
