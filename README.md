# DyslexAid

A free Chrome extension for people who find reading on screens hard work. It
reads any page aloud, marking each word as it goes, and it can make the page
easier to look at: more space, a font you choose, a ruler for your line, soft
colors, and less clutter.

**[Try it on a sample article](https://prathammukewar.github.io/dyslexaid/)**
without installing anything.

![A cursor picks Dyslexia, Focus, and Low vision, and the article changes each time. Then the article is read aloud and each word lights up.](docs/img/demo.gif)

## What it does

| | |
|---|---|
| Read aloud | Reads the text you selected, or the article, or from the paragraph you right-click. You can pause, skip a sentence, and change the speed |
| Font | One plain font everywhere, or OpenDyslexic. Code, maths, and icons keep theirs |
| Spacing | More room between letters, words, and lines |
| Reading ruler | A strip on the line you are on. It follows the mouse, the voice, or Alt+Up and Alt+Down (Option on a Mac) |
| Line focus | Dims everything except 1, 3, or 5 lines |
| Tint | Six soft colors over a bright page |
| Calm mode | Stops animations, and videos that start by themselves |
| Hide images | Fades pictures until you point at them |
| Bold word starts | Bolds the first part of each word |
| Underline links | So links don't rely on color |
| Text size | Up to 160% |

Three starting points (Dyslexia, Focus, Low vision) turn on a sensible set in
one click. Any website can be left out.

## Does it work?

It depends on the person, and the evidence is uneven. Reading aloud has the best
support, and extra letter spacing is promising. Special fonts, bold word starts,
and tints have not been shown to improve reading, though plenty of people like
them. [The website](https://prathammukewar.github.io/dyslexaid/#evidence) links
the studies, including the ones that found nothing. DyslexAid itself has not
been tested in a study, and it is not a treatment.

## Install

It isn't in the Chrome Web Store yet.

1. Download the zip from the [latest release](https://github.com/prathammukewar/dyslexaid/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on Developer mode at the top right.
3. Click Load unpacked and choose the folder.

A welcome page opens with the starting points. You need Chrome 120 or newer.

## Privacy

There is no account and no tracking, and the extension never goes online. Chrome
offers online voices that send text to a server, so DyslexAid only uses voices
installed on your computer. If there are none for the page's language, it says
so and stays quiet. More in [PRIVACY.md](PRIVACY.md).

## How it is built

There is no build step and nothing to install. Settings live in
`chrome.storage.sync`. The popup and the settings page only write to it, and a
content script in every tab listens and applies. Most features are an attribute
on `<html>` that `content/content.css` responds to.

Real websites are where reading extensions tend to break, so a few parts are
less obvious than they look:

- **Bold word starts never edits the page.** The usual way is to wrap part of
  each word in a `<b>` tag. Sites built with React crash when something else
  replaces their text. Here the browser paints the letters heavier through the
  CSS Custom Highlight API, and the HTML stays exactly as it was. Only text near
  the screen is marked, so long pages stay quick.
- **The ruler finds real lines.** It asks the browser which letter is nearest to
  the mouse, measures that line, and sits on it, whatever the text size.
- **Nothing is attached to `<body>`.** A filter or zoom on `<body>` drags every
  fixed element along with it, the site's own header included. The tint is a
  sheet multiplied over the window, and everything else hangs off `<html>`.
- **The voice runs in the service worker.** Chrome won't let a page speak until
  it has been clicked, and this way leaving the page stops the voice.
- **Calm mode ends animations and does not remove them.** Text that fades in
  would otherwise never show up.

## Tests

```
node tools/smoke.mjs
```

This loads the extension into real Chrome and uses it: install, welcome page,
every switch and setting, an update with tabs open, reading aloud with a silent
stand-in voice, and a [page full of patterns](tools/fixture.html) that break
extensions like this one. It has no dependencies. GitHub runs it on every push,
along with `tools/voices.mjs`, which reads the sample with a real Mac voice at
volume zero and checks that the words light up in order.

After changing anything in `content/` or `lib/`, run `node tools/sync-site.mjs`.
The demo on the website is built from those same files.

## Known limits

Google Docs draws its text as a picture, so nothing here can reach it. The same
goes for PDFs and for pages inside a frame.

## Credits

[OpenDyslexic](https://opendyslexic.org) is by Abbie Gonzalez, under the
[SIL Open Font License](fonts/OFL.txt). Everything else is [MIT](LICENSE).
