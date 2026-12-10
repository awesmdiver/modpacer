<p align="center"><img src="assets/release-v1.0.0-banner.png" alt="ModPacer: easily install new mods and keep them on pace with updates"></p>

## What is ModPacer?

ModPacer is a Windows tool that connects your mod manager to the [SkyrimNet Plugin Hub](https://fateless.ai/plugins). It runs in your system tray and opens in your web browser. It checks the SkyrimNet mods you have installed, shows which ones have a new version, and lists the Hub mods you do not have yet. One click installs or updates them for you.

It works with **Vortex** and **Mod Organizer 2**, for **Skyrim Special Edition and Skyrim VR**.

## Why use it?

SkyrimNet's plugins come from many different authors, and they do not notify you when they update. Without a tool you would have to visit each mod's page and compare versions by hand.

ModPacer does that for you. Open it, see at a glance what is out of date and what you are missing, and update or install it right there. Each mod shows its cover picture and a short description, and a search box helps you find one fast.

- **With Vortex:** It installs straight in and keeps each mod's place in your collections. Once the included Vortex Bridge is added, Vortex itself does a quick background check every time it starts. If any of your mods have updates, you get a notification inside Vortex. ModPacer does not need to be running for this, and you can turn it off in ModPacer's Settings.
- **With Mod Organizer 2:** It downloads the files into your downloads folder, ready for you to add. It never changes MO2 itself. In setup you pick your Mod Organizer 2 folder (the one with `ModOrganizer.exe`) and ModPacer finds your mods from it.

## 🆕 Follow mods that are not on the Hub (beta)

Press **+** to add a mod ModPacer would not know about otherwise: a GitHub project's releases page, a file page on LoversLab, or a folder on your PC. ModPacer tells you when something newer shows up, and for GitHub it can download it. One mod can have more than one source, and you can pin the one you trust.

A mod from a folder updates or installs in one press, and newer numbered builds (like dev9, then dev10) are offered. With Vortex, ModPacer follows the copy you have switched on and leaves your other copies alone. A followed mod that is also on the Plugin Hub shows once.

LoversLab pages sit behind your sign-in, so a small helper in your browser (Edge or Chrome, loaded by hand) reads only the pages you add. It talks to ModPacer on your PC and nowhere else. **Settings** walks you through setting it up.

This is new, so it is marked **beta**. If something looks wrong, please say so on the [Issues page](https://github.com/awesmdiver/modpacer/issues).

## 📋 What you need

- **Windows.**
- **[SkyrimNet](https://github.com/MinLL/SkyrimNet-GamePlugin)** installed.
- **Vortex** or **Mod Organizer 2**.

## 🚀 Getting started

1. **Run `ModPacer-Setup-2.1.0.exe`.** It installs just for you (no administrator needed) and tells you what to expect as it goes. *(Prefer no installer? The portable zip works too: unzip it anywhere you like.)*
2. **ModPacer opens in your browser** when the installer finishes. If it doesn't, double-click its small icon in your system tray down by your clock (or right-click it and choose **Open ModPacer**). You'll also find ModPacer in your Start Menu. *(With the portable zip, double-click `ModPacer.exe`, or run `start.bat`.)*
3. **Follow the guided setup.** A pop-up goes step-by-step to help you pick your mod manager and finds your Skyrim folder. If you choose Vortex, it points you to the Vortex Bridge that comes in the package and shows you how to add it to Vortex (drop its zip onto Vortex's Extensions page).
4. **Let it check.** Once setup is done, ModPacer looks for new versions right away.

Stuck on anything? Check the **Help** tab inside ModPacer.

## 🤝 Credits

Built with ideas and code from [Vortex](https://github.com/Nexus-Mods/Vortex) and [fomod-installer](https://github.com/Nexus-Mods/fomod-installer) (Nexus Mods), 7-Zip by Igor Pavlov, the [SkyrimNet Plugin Hub](https://github.com/MinLL/SkyrimNet-Plugins), [Mod Organizer 2](https://github.com/ModOrganizer2/modorganizer) (the layout of its settings file), fateless.ai (the icon and the Plugin Hub API), [Vortex Collection Tools](https://github.com/awesmdiver/vortex-collection-tools) (how ModPacer updates and removes mods in Vortex), the Vortex Bridge, and [GitHub](https://github.com) and LoversLab (the places Add a mod can follow; ModPacer reads only the pages you add).

## 📄 License

[GPL-3.0](LICENSE). Free to use, change and share under the same terms.

## 💬 Need help?

Start with the **Help** tab inside ModPacer. Found a bug, or have an idea? Open an issue on the [Issues page](https://github.com/awesmdiver/modpacer/issues): there is a short form for each.

## 🧰 More from the author

ModPacer is one of a small set of free tools for a smoother modded Skyrim. See them all on the [tools page](https://awesmdiver.github.io/).
