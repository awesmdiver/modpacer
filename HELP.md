# ModPacer help

Easily install new mods and keep them on pace with updates. This page answers common questions.

## The page at a glance

The top of the page has tiles that count your mods. Click one to jump to its section.

- **Updates ready:** Mods you have that have a newer version. Click **Update** on one, or **Update all**.
- **Needs you:** Mods ModPacer can't update by itself, for example ones only on Nexus. With Vortex, download the file yourself, then click **Import file**. With Mod Organizer 2, ModPacer opens the Nexus page for you. (If you add a Nexus Premium key, ModPacer can download Nexus mods for you!)
- **Up to date:** Mods that are already on the latest version.
- **Not installed:** Mods in the catalog that you don't have yet. Click **Install** on one, or **Install all**.
- **Disabled:** Mods you turned off in your mod manager. This tile only shows if you have at least one disabled mod and **Ignore disabled mods** is turned on in your **Settings**.
- **Excluded:** Mods you told ModPacer to leave alone. This tile only shows when you have actually excluded something.

Tiles with nothing to count are hidden. While ModPacer reads your mods, a short line under the tiles says **Still gathering information. These numbers may change.** This message goes away by itself when finished.

**Not on the Hub:** Mods you have installed that the Plugin Hub does not list. If a mod used to be on the Hub but was removed, its row will tell you.

**Which section is open:** When ModPacer starts, it opens the first section that has something in it: **Updates** if there is an update, otherwise **Up to date**. Open or close any section yourself and ModPacer leaves it exactly how you set it.

**Search:** The box to the left of **Sort by** lets you find mods fast. Type a few letters of a mod's name, author, or description. Every word you type has to match (in any order), and the list narrows as you go. Sections with a match open automatically and show how many mods fit, like **(3 of 20)**. Click the **x** or press **Esc** to clear the search and put your sections back the way they were. Press `/` anywhere to jump straight to the search box. While searching, bulk buttons like **Update all** are hidden since they affect the whole list.

**Sort by:** above the list, pick **Default order**, **Name A to Z** or **Name Z to A**. It sorts inside each section, and ModPacer remembers your choice.

**Pictures and descriptions:** Each mod shows its cover picture (if the author added one) and a short description. Click **Show more** to read the rest. ModPacer saves these on your PC after the first time so they don't download again. To hide the pictures, turn off **Show mod pictures** in **Settings**; the descriptions stay.

**Programs, not mods:** A few things on the Hub are standalone programs with their own installers, like **SkyrimNet MultiProxy**, **PandorumLLM**, and ModPacer itself. ModPacer never tries to install these into Vortex or Mod Organizer 2. Instead, their row shows the version, lets you know if a newer one is out, and gives you an **Open download page** button so you grab it and set it up yourself.

**"Installed, but Vortex doesn't know its version":** This shows for hand-installed mods. ModPacer first checks the file name for a version (like `v0-3`) and offers an **Update** if yours is older. If the file name also has no version, you get a choice. Click **Update** to install the latest version, or **It's <version>** if you already have it. If you click that by mistake, **Update anyway** lets you fix it.

## Adding a mod you follow yourself (beta)

### Add a mod

ModPacer follows the mods in the Plugin Hub for you. For a mod that isn't there, press the **+** button at the top of the Mods page. Add mod is beta: if something confuses you or breaks, please say so on the project's GitHub Issues page.

1. Press **+** and choose **Where it lives**: **A project's releases page**, **A file page there**, or **A folder on this PC**.
2. Paste the link or choose the folder, and give it a name (or leave it empty so ModPacer finds one).
3. Type your current version (or leave it empty if it isn't installed), then confirm what ModPacer finds.
4. If you use Vortex or Mod Organizer 2, ModPacer asks which mod in your manager this is.

### What a followed mod can do

The new row appears on the Mods page. Its menu lets you click **Update version** (to type the version you just installed), **Update the link**, **Add another source** (a second place to look for the same mod), pin the source you trust, and **Stop tracking** (ModPacer stops following it without removing your files).

- **The copy you use:** With Vortex, ModPacer follows the copy that is switched on, and updating leaves your other copies alone. If more than one copy is switched on, leave one on, then click **Check now**.
- **Variants:** A row shows the mod's Vortex variant beside the version, and newer variant builds are offered.
- **Also on the Plugin Hub:** A followed mod shows once, and your followed row is the one that updates it.

### GitHub

- GitHub: The row shows the newest release and a **Download** button. A picture comes from the release or the project's front page.

### A folder on this PC

- **A folder on this PC**: ModPacer only reads the folder. Tell it the format using **How the files are named** (for example `{name} {version}.zip`); it previews the newest file before you save. A folder mod updates or installs in one press, and newer numbered builds (like dev9, then dev10) are offered.

### LoversLab

- LoversLab: Needs the browser helper (next section). The row only opens the page: install the new version by hand, then press **Update version**.

### When versions don't match

If a page lists a lower version than yours, or ModPacer can't compare them, the row asks you to look. Press **Accept this version** to tell ModPacer the listed version is correct.

## The browser helper (only for LoversLab)

LoversLab pages sit behind your sign-in, so a small helper in your browser reads them for you.

### Set it up

1. In your browser, open the Extensions page: paste `edge://extensions` or `chrome://extensions` into the address bar (the pop-up has a copy button for each), and turn on **Developer mode**.
2. In ModPacer, copy the helper folder location (the pop-up and **Settings** show it with a copy button).
3. Press **Load unpacked**. In the window that opens, click the address bar at the top, paste the location you copied (Ctrl+V), press Enter, then press **Select Folder**.
4. Click the helper's icon in your browser, paste the code from ModPacer once, press **Connect**, then press **Allow LoversLab** and say yes when the browser asks.
5. Make sure you are signed in to LoversLab in this browser.
6. Back in ModPacer, press **Check again**. The settings line shows when it connects.

### Good to know

- Anyone using the same browser profile can use the helper and your LoversLab sign-in. Use a profile you trust.
- The helper reads only the pages you add and talks only to ModPacer on this PC.
- It checks about every four hours per page, and a new LoversLab row can take up to half a minute the first time.
- The pairing code works for 30 minutes; you can make a new one anytime or remove the helper's access.
- If LoversLab asks you to sign in again, open it in your browser and sign in; ModPacer checks again by itself.

### Updating the helper

- When ModPacer says **Browser helper update available**, open the browser's Extensions page (`edge://extensions` or `chrome://extensions`), find **ModPacer browser helper**, and click the **Reload** icon (↻) on its card. It is on the Extensions page, not in the helper's own little window.
- A manually loaded helper never updates itself; ModPacer tells you on the Mods page, in Add a mod and in **Settings** when an update is available.

## The "..." menu, skipping and excluding

Every mod has a **...** button next to its two small icons. Click it to open a short menu:

- **Skip this update:** This option appears when a mod has an update. ModPacer skips that specific version. The mod moves to the **Up to date** section with a note saying **Skipping 2.6.0** (with the actual version number) and a **Stop skipping** link. When a newer version comes out later, the update shows up again automatically.
- **Exclude this mod:** ModPacer leaves the mod alone completely. It never checks, downloads, or updates it. The mod also will not appear in your Vortex update notices. Instead, it moves to the **Excluded** section at the bottom of the page. Use this for mods you manage yourself or just do not want to hear about.

**Changing your mind:** Open the **...** menu on a mod in the **Excluded** section and click **Include again**. The mod goes right back to where it belongs. To cancel a skipped update, just click **Stop skipping**.

## Disabled mods

Sometimes you install a mod just for its mesh or texture files, then turn it off in your mod manager. ModPacer keeps offering updates for these disabled mods, which is not very helpful.

To fix this, turn on **Ignore disabled mods** in **Settings**. The mods you turned off will stop showing up as updates. Instead, they move to their own **Disabled** section just above **Mods not installed**. ModPacer will not check or download them. Turn a mod back on in your mod manager, and it returns to the normal sections during the next check. This switch is off by default.

If ModPacer cannot tell whether a mod is turned on (like when Vortex is closed), it assumes the mod is on and shows it normally.

## Empty placeholder plugins ("dummy masters")

Some players keep a tiny empty plugin file in place of a removed mod so an older save game still loads. ModPacer calls this a dummy master or stub. When a mod looks like a placeholder, its row asks **Is this an empty placeholder (dummy master)?**

Click **Yes, exclude it**, and ModPacer leaves it alone. The mod moves to the **Excluded** section and is marked as a **Placeholder mod**. Click **No, it's the real deal**, and ModPacer treats it normally and will never ask again.

If ModPacer cannot verify that a mod is real, you can still exclude it using the **...** menu. In the **Excluded** section, it will show a note saying **Installed, not verified**.

## Newer versions on GitHub or Nexus

Sometimes a mod author's GitHub or Nexus page has a newer version than the Plugin Hub lists. When this happens, a link appears under the mod's button saying **Current GitHub version: 1.2.3** or **Current Nexus version: 1.2.3**.

Click the link to open their page and download the newer version yourself. The install button will still only install the version listed on the Hub. Note that Nexus links require you to enter your Nexus key in **Settings**.

## Vortex Bridge (for Vortex users)

**What it is:** Vortex Bridge is a tiny add-on for Vortex. It lets ModPacer see the mods you have in Vortex and install new ones for you.

**Do I need it?** Yes, if you use Vortex. If you use Mod Organizer 2, skip this part.

**How to get it:** Vortex Bridge comes inside the ModPacer download. ModPacer can't add it to Vortex for you, so you do that part in Vortex:

1. In ModPacer's setup, click **Get the Vortex Bridge**. It opens the folder with `vortex-bridge.zip` in it.
2. In Vortex, click **Home**, then **Extensions**.
3. Drag `vortex-bridge.zip` onto the **Drop File(s)** box at the bottom of the page.
4. Restart Vortex if it asks you to. Then check that **Vortex Bridge** is in the list and says **Enabled**.
5. Back in ModPacer, click **Check again**.

The file is in the `helper` folder inside your ModPacer folder.

**If ModPacer says a newer Vortex Bridge comes with it:** you can click **Skip**: the one you have still works. To update it:

1. In Vortex, click **Home**, then **Extensions**.
2. Remove the existing extension and restart Vortex.
3. Drag `vortex-bridge.zip` onto the **Drop File(s)** box at the bottom of the page.
4. Restart Vortex if it asks you to.
5. Back in ModPacer, click **Check again**.

**Why remove it first?** If you drop the new one on top, Vortex shows both versions until it restarts. If you then remove the older one, Vortex removes the new one too, because they are the same extension.

**Why does ModPacer sometimes wait on Vortex?** For the Bridge to answer, Vortex needs to be open, finished loading, and clear of any pop-up messages. While Vortex is busy, rows will say **Waiting for Vortex...**. ModPacer will keep asking on its own for about three minutes, spacing out the tries. Vortex can just be slow right after starting or when installing a big collection. If it still doesn't answer, you'll get a note with a **Retry** button. The log (`update.log`) records every attempt and the reason for the wait.

## Installing and updating

1. Click **Install** or **Update** on a mod.
2. Watch the progress on the screen. If the mod has options to pick (a FOMOD), a screen will pop up. Pick what you want and carry on.
3. When you are done with a batch of mods, click the **Deploy** button. This tells Vortex to apply your mods, and ModPacer shows you the progress. ModPacer waits until Vortex actually finishes installing a mod before it offers **Deploy**.
4. Open Vortex and make sure the mod's plugins are turned on. ModPacer turns them on when it can, and tells you when it does. (If you turned a plugin off yourself, it stays off.)

If Vortex is waiting for you to click something (like a pop-up warning), ModPacer will tell you. Just switch to Vortex, answer the pop-up, and ModPacer will keep going.

**For Mod Organizer 2 users:** ModPacer downloads new files straight into your MO2 downloads folder and stops there. You install them in MO2 just like you normally do. In **Settings**, pick your **Mod Organizer 2 folder** (the one with `ModOrganizer.exe`). ModPacer reads it to find your mods and your Skyrim folder. It never changes your mods or Mod Organizer 2's settings.

Without extra details, MO2 guesses a mod's name from its file name. That guess can come out long and wrong.

To fix this, turn on **Fill in download details for Mod Organizer 2** in **Settings**. ModPacer will ask you to confirm your downloads folder first.

When it is on, ModPacer saves a small `.meta` file beside each download. If a download already has one, ModPacer only adds the details it is missing. Your downloads keep their own file names. When you install from MO2's **Downloads** tab, MO2 reads that file, shows the right mod name, and can offer to replace the mod you already have.

A few limits apply:

- Nexus Mods downloads get a `.meta` file. GitHub and folder downloads get one only if they match one installed mod.
- Files you download by hand (with a free Nexus account) do not get a `.meta` file.
- If a mod has its own step-by-step installer, MO2 may still suggest the installer's own name.

Turning the setting off leaves the `.meta` files already saved where they are.

## How to Change Your Mod Manager in ModPacer

ModPacer only prompts you to select a mod manager during its initial setup. To switch between managers like Vortex and Mod Organizer 2, you must perform a fresh reset. This process will not affect your installed mods.

1. Right-click the ModPacer icon in your system tray (next to the clock) and select **Stop**.
2. Open the ModPacer folder: where `ModPacer.exe` is (`%LOCALAPPDATA%\Programs\ModPacer` if you used the installer, or the folder you unzipped).
3. Delete the file `config.json`. Note: This will erase your ModPacer configuration, including settings like your Nexus key.
4. Start ModPacer again to trigger the setup pop-up and choose your new mod manager.

## Adult (NSFW) mods

Adult mods are hidden by default. To see them, turn them on in **Settings**. It will ask "Are you 18 or older?" just once. These mods carry an **NSFW** tag so you know what they are.

## "Requires X"

Some mods need another mod to work. If you see "Requires X. Install it before this mod," make sure to install that required mod first! ModPacer does not install requirements for you automatically.

## Visits, endorsements and the plugins page

Each mod shows its **visits** and **endorsements** from the SkyrimNet Plugin Hub. You will also see two links: **Mod page** (the mod's own page, usually GitHub) and the **fateless.ai icon** (the mod's page on fateless.ai/plugins).

When you install a mod, update one, or open a mod's page from ModPacer, it pings fateless.ai so the author gets credit for the visit. **Only the mod's name (its id on the Hub) is sent, nothing about you.** This is always on, the same as visiting that page yourself, and it keeps the mod authors' counts right.

## For mod authors

If players use ModPacer to install and update your mod:

- **fateless.ai records it.** Each install, update, or page open through ModPacer is counted on your plugin's page at fateless.ai/plugins, the exact same place your other visits show up. It counts once per person action, per version.
- **Your own page counts it too.** For a GitHub mod, ModPacer downloads the file directly from your release, so GitHub's download count goes up as it always does. For a Nexus mod, ModPacer opens your Nexus page and the person downloads it there, so Nexus counts it.
- **Your credit stays attached.** Every single row names your mod and links directly to your mod page and your fateless.ai page. ModPacer never hides where a mod came from.
- **Endorsements are yours.** ModPacer only displays endorsement counts from the Hub. It can't endorse for anyone yet, and it never changes your numbers.

Want your mod listed? Publish it on the SkyrimNet Plugin Hub and ModPacer will find it.

## Privacy

- Everything ModPacer saves lives right in its own folder. To completely remove ModPacer, just delete that folder.
- Your Nexus key, if you add one, stays safely on your PC.
- ModPacer keeps a small log in its own `logs` folder, with no keys in it. Turn it off any time with **Enable logging** in Settings.
- To tell you when a new ModPacer is out, it reads its own listing on the Plugin Hub, the list it already reads. Turn it off any time in **Settings**.
- ModPacer asks GitHub (where the Hub keeps its files) for cover pictures and descriptions, but only for the mods currently on your screen. This request sends nothing about you and works just like opening the page yourself. You can turn pictures off with **Show mod pictures** in **Settings**.
- Apart from that, the only thing ModPacer sends is the mod's name (its id on the Hub) to fateless.ai when you install, update, or open a page. Nothing about you.

## Fixing a stuck update

If a mod keeps offering an update you already installed, ModPacer and your mod manager are out of sync. This can happen when a mod's author changes the mod's name, or the names of its files. The easiest fix is a fresh start for that one mod:

1. Completely remove the mod in your mod manager.
   * **Vortex:** Remove the mod, and remove its archive too.
   * **MO2:** Remove the mod from your mod list, then delete its file from your Downloads tab.
2. In ModPacer, click **Check now**.
3. Click **Install** next to the mod to download it fresh.

If the same mod gets stuck again, please tell us. In ModPacer, open **Settings** and click **Open log folder**. Share your `update.log` file on our [Issues page](https://github.com/awesmdiver/modpacer/issues) along with the mod's name so we can get it fixed. (Please don't send `config.json`.) The log only exists if **Enable logging** is turned on in **Settings**, so switch it on first and let the problem happen once more.

## Stuck?

- **"Vortex isn't answering":** Check that Vortex is open and has no pop-ups waiting, then click **Retry**. Seeing **Waiting for Vortex...** is completely normal while Vortex starts or installs a collection. ModPacer keeps trying on its own.
- **A mod shows under "Not on the Hub" but it is on the Hub:** ModPacer matches a mod to its Hub entry using its id, name, or GitHub page. If an author published it under a completely different id and name, let us know on the Issues page.
- **Nothing shows up in a section:** The tile might count a mod, but the list can be empty if that mod is filtered out (like a hidden adult mod).
- **"I can't find SkyrimNet":** In **Settings**, pick your **Mod Organizer 2 folder**, or pick the **SkyrimNet folder** yourself (the one with a `config` folder inside it). ModPacer's message lists the folders it checked.
- **Still stuck?** Open **Settings**, press **Open log folder**, and send us `update.log` on the [ModPacer Issues page](https://github.com/awesmdiver/modpacer/issues). Please don't send `config.json`: it holds your settings, including a Nexus key if you added one.
