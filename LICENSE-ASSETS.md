# Licensing of the art in this package

This package contains **Habitica UI assets**: the images, icons, sprites, audio and other art in the built client
(`upstream/website/client`, shipped in `upstream/website/client/dist`), made by HabitRPG, Inc. They are licensed
**CC-BY-NC-SA 3.0** (Creative Commons Attribution-NonCommercial-ShareAlike 3.0), not GPL.

From the upstream `LICENSE` (https://github.com/HabitRPG/habitica/blob/develop/LICENSE; a copy is in `LICENSE`):

> Assets and content designed for HabitRPG are licensed under CC-BY-NC-SA 3.0:
> http://creativecommons.org/licenses/by-nc-sa/3.0/
>
> Assets and content designed for Mozilla BrowserQuest are licensed under CC-BY-SA 3.0:
> http://creativecommons.org/licenses/by-sa/3.0/

- Licence text: https://creativecommons.org/licenses/by-nc-sa/3.0/
- Original project and credit: Habitica, https://github.com/HabitRPG/habitica, (c) HabitRPG, Inc.
- Non-commercial: these assets may not be used for commercial purposes, and anything derived from them must carry the
  same licence. Do not sell or monetise this package.

**Not shipped:** the character and equipment art (the `habitica-images` repository: avatars, gear, pets, mounts, quest
and background images). The client loads it from Habitica's own servers at run time, through this app's backend pass-through
(`/habitica-assets/`), which does not cache or store it; offline it is simply not shown.
Promotional images that no page uses (`static/merch`) are removed from the build.

**Code:** Habitica's source code is GPL-3.0 (GNU General Public License, version 3,
http://www.gnu.org/licenses/gpl-3.0.txt), and so are the patches and the app code in this repository.
