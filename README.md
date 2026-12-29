<p align="center"><img src="Logo.png" width="110" alt="Velox Flow / نَقَّال"></p>

<h1 align="center">نَقَّال — Velox Flow</h1>

<p align="center">مدير نسخ ونقل ملفات سريع وخفيف للويندوز، مبني بـ Rust و Tauri 2.</p>

<p align="center">
  <b>الإصدار الحالي: 1.0.0</b> — التحميل من صفحة <a href="../../releases/latest">Releases</a>
</p>

---

## بالعربي

### إيه هو البرنامج؟

**نَقَّال (Velox Flow)** برنامج ويندوز بديل لنافذة النسخ واللصق بتاعة الويندوز. بتضيف الملفات والمجلدات في قائمة، تحدّد الوجهة، وتشوف السرعة والوقت المتبقي لكل ملف وللنقلة كلها. البرنامج ملف تنفيذي واحد (حوالي 4 ميجا) شغّال بورتابل من غير تثبيت.

### المميزات

**النقل نفسه**
- نسخ أو نقل، باختيار من أعلى النافذة.
- النقل اللحظي: لو المصدر والوجهة على نفس الدرايف، النقل بيحصل بتغيير مسار فوري (`rename`) بدل ما ينسخ البايتات. لو مختلفين، بينسخ الأول وبعدين يمسح المصدر.
- المجلدات بتتفكّ تلقائياً لكل الملفات اللي جواها، والمجلدات الفاضية بتتحفظ.
- إضافة عناصر وقت النقل شغّال: بتدخل آخر القائمة وتتكمّل معاها.

**القائمة**
- إضافة بالسحب والإفلات، أو زرار «ملفات» و«مجلد».
- تحديد/إلغاء تحديد أي صف، بحث بالاسم، فلتر (الكل / المحدد / غير المحدد).
- عرض شجري أو عرض مسطّح، مع ترتيب الصفوف بالسحب (في العرض المسطّح)، وتغيير عرض الأعمدة.
- كليك يمين على صف: وجهة مخصصة للعناصر المحددة، إرجاعها للوجهة الافتراضية، تحديد أو إلغاء تحديد، أو حذفها من القائمة.
- شريط سفلي بيوضّح المحدد من الإجمالي والحجم الكلي، وبادج المساحة الفاضية في الوجهة.

**قوائم محفوظة (.velox)**
- حفظ القائمة الحالية في ملف `.velox` (JSON فيه العناصر والوجهة ونوع العملية وسياسة التعارض والأخطاء).
- فتح قائمة: استبدال القائمة الحالية أو دمجها، واستخدام وجهة القائمة أو الوجهة الحالية أو وجهة جديدة.
- الملف مرتبط بالبرنامج: دبل كليك على `.velox` بيفتحه، وكذلك تمريره كوسيط من سطر الأوامر.

**التعارضات والأخطاء**
- تعارض الأسماء: سؤال / استبدال / إعادة تسمية تلقائية / تخطي — مع خيار «طبّق على الباقي».
- أخطاء النقل: سؤال / إعادة محاولة تلقائية 3 مرات (بفاصل ثانيتين) / نقل العنصر لآخر القائمة / تخطي / إيقاف.
- فحص المساحة قبل البدء: لو المساحة في الوجهة مش كافية، بيقولك المطلوب والمتاح والعجز، وتختار: تحديد ما يكفي المساحة تلقائياً، أو تغيير الوجهة، أو المتابعة على أي حال.

**المتابعة الحية**
- تقدم الملف الحالي وتقدم النقلة الإجمالي، السرعة الحالية، متوسط السرعة، الوقت المتبقي، والوقت المستغرق.
- شريط تقدم نابض بالسرعة (Speed Pulse) وشاشة Done عند الاكتمال.
- إيقاف مؤقت / استئناف / إلغاء.
- «تتبع النشط»: القائمة بتلفّ لوحدها على الملف اللي بيتنقل.

**بعد الاكتمال**
- لا شيء، أو تشغيل قائمة `.velox` تانية، أو فتح ملف معيّن، أو قفل الشاشة، أو وضع السكون، أو إيقاف تشغيل الجهاز (بعد 5 ثواني).

**التقارير**
- تقرير بالنقل: تبويب للأخطاء وتبويب للتعارضات.
- تصدير HTML (فيه رسم بياني للسرعة وجدول قابل للفلترة) أو CSV.
- حفظ تلقائي: يدوي فقط / عند وجود أخطاء أو تعارضات / بعد كل نقلة — ومجلد حفظ مخصص.
- «إعادة محاولة الأخطاء فقط»: بيحدد العناصر اللي فشلت ويبدأ النقل بيها تاني.

**تكامل مع الويندوز**
- أيقونة في شريط المهام (System Tray): الإغلاق بيصغّر للتري لو الخيار شغال، والقائمة فيها فتح/خروج نهائي.
- نسخة واحدة بس: لو فتحت البرنامج وهو شغال، بيروح للنافذة المفتوحة.
- قائمة كليك يمين في الويندوز: «نقل بـ نَقَّال» على الملفات والمجلدات.
- التشغيل مع الويندوز (بينسخ نفسه لـ `%LOCALAPPDATA%\VeloxFlow\VeloxFlow.exe` ويسجّل في `Run`).
- اعتراض Ctrl+V في نوافذ المستكشف (اختياري، مقفول افتراضياً): لو عملت Ctrl+V على ملفات في مستكشف، البرنامج بيفتح بالملفات دي ووجهتها المجلد اللي انت فيه، ونقل لو كنت بتقص.

**الواجهة**
- شريط عنوان مخصص (النافذة من غير إطار ويندوز).
- مظهر داكن وفاتح.
- وضع مصغّر 480×255 مع «تثبيت فوق النوافذ».
- 7 لغات: عربي (RTL)، إنجليزي، فرنسي، إسباني، ألماني، روسي، صيني.
- نغمة هادية عند اكتمال النقل (اختيارية).

### المتطلبات

- ويندوز 10 أو 11 (64-بت).
- WebView2 Runtime — موجود افتراضياً في ويندوز 11 وفي معظم تحديثات ويندوز 10.
- مفيش تثبيت: البرنامج بورتابل، شغّله من أي مكان.

### البناء من السورس

محتاج:
- **Rust** (stable) — الكود على `edition 2024`، يعني Rust 1.85 أو أحدث.
- **Visual Studio Build Tools** مع حمل عمل «Desktop development with C++» و Windows SDK.
- **Node.js 18+** — بس لو هتستخدم Tauri CLI (`npm run tauri`). الواجهة HTML/CSS/JS ثابتة ومش محتاجة bundler.

```bash
npm install          # مرة واحدة
npm run tauri dev    # تشغيل في وضع التطوير
npm run tauri build  # بناء نسخة الإصدار + المثبّتات
```

أو من غير Node خالص (الواجهة بتتضمّن جوه الملف التنفيذي وقت البناء):

```bash
cd src-tauri
cargo build --release
```

الناتج: `src-tauri/target/release/velox-flow.exe` — ده نفس الملف اللي بيتنشر في الإصدارات باسم `VeloxFlow.exe`.

### هيكل المشروع

```
src/                      الواجهة (HTML/CSS/JS بدون فريمورك)
  index.html              هيكل النافذة وكل الـ modals
  main.js                 منطق الواجهة: القائمة، النقل، التقارير، الإعدادات (~1600 سطر)
  locales.js              نصوص الـ 7 لغات
  styles.css              التنسيقات والمظهر الداكن/الفاتح
src-tauri/
  src/lib.rs              أوامر Rust ومحرك النقل بالكامل (~1700 سطر)
  src/main.rs             نقطة الدخول
  tauri.conf.json         إعداد النافذة والحزمة والأيقونات
  capabilities/           صلاحيات Tauri
  icons/                  أيقونات البرنامج
  Cargo.toml
.github/workflows/
  build-windows.yml       بناء الملف التنفيذي على GitHub Actions (windows-latest)
```

### القيود المعروفة في 1.0.0

- ويندوز فقط. التكامل مع المستكشف والتشغيل مع الويندوز واعتراض Ctrl+V وقلب الشاشة/السكون/الإغلاق كلها ويندوز-سبيسيفيك.
- مفيش استكمال بعد الإلغاء أو بعد قفل البرنامج: النقل بيبدأ من الأول، والملف الجزئي في الوجهة بيتمسح عند الإلغاء.
- بينسخ محتوى الملف بس: تواريخ التعديل والخصائص والصلاحيات (ACL) مش بتتنقل.
- مش بيتابع الـ symlinks أو الـ junctions.
- مفيش تحقق بالـ hash بعد النقل.
- مفيش جدولة ولا طابور بيفضل محفوظ بعد قفل البرنامج (القوائم بتتحفظ، التقدم لأ).
- السرعة والوقت المتبقي تقديريين (بيتحسبوا على نافذة قصيرة ~0.4 ثانية).
- المسارات الأطول من حد MAX_PATH في الويندوز ممكن تفشل.
- الحفظ التلقائي للتقرير HTML بس؛ تصدير CSV يدوي.
- ملفات `.velox` بتخزّن مسارات مطلقة، فلو نقلت الملفات من مكانها القائمة هتبوظ.
- الترخيص لسه ما اتحددش.

### الحقوق

البرنامج من تطوير **WorkArounD** — [GitHub](https://github.com/WorkAroundEasy) · [Facebook](https://www.facebook.com/workaroundeasy/)

---

## English

### What it is

**Velox Flow (نَقَّال)** is a Windows file copy/move manager built with Rust and Tauri 2. Instead of the stock Windows copy dialog you get a list you can build up, check and uncheck, point at a destination, and watch with live speed, average speed, ETA and elapsed time. It ships as a single portable executable (about 4 MB), no installer required.

Current version: **1.0.0** — download from [Releases](../../releases/latest).

### Features

**Transfer**
- Copy or Move, chosen in the top bar.
- Instant move: when source and destination are on the same drive, a move is a `rename` instead of a byte copy. Across drives it copies, then deletes the source.
- Folders are expanded recursively; empty folders are preserved.
- Add items while a transfer is running — they queue at the end and are picked up.

**The list**
- Add by drag and drop, or with the Files / Folder buttons.
- Check or uncheck any row, search by name, filter (all / selected / unselected).
- Tree view or flat view, drag-to-reorder rows in flat view, resizable columns.
- Right-click a row: set a custom destination for the selected items, reset to the default destination, check/uncheck, or remove from the list.
- Footer shows selected vs total items and size, plus a free-space badge for the destination.

**Saved lists (.velox)**
- Save the current list to a `.velox` file (JSON: items, destination, copy/move, conflict and error policies).
- Open a list: replace or merge with the current list, and use the saved destination, the current one, or a new one.
- `.velox` files are associated with the app — double-clicking one opens it, and a path passed on the command line is loaded at startup.

**Conflicts and errors**
- Name conflicts: ask / overwrite / auto-rename / skip, with "apply to the remaining items".
- Transfer errors: ask / auto-retry 3× (2 s apart) / move the item to the end of the queue / skip / abort.
- Free-space check before starting: if the destination is short, it shows required, available and shortfall, and offers to auto-fit the selection to the space, change the destination, or continue anyway.

**Live progress**
- Per-file and total progress, current speed, average speed, ETA, elapsed time.
- Speed-pulse progress bar, and a Done screen on completion.
- Pause / Resume / Cancel.
- Auto-follow keeps the list scrolled to the file being transferred.

**After completion**
- Do nothing, run another `.velox` list, open a specific file, lock the workstation, sleep, or shut down (5 s).

**Reports**
- Per-transfer report with an Errors tab and a Conflicts tab.
- Export to HTML (speed chart plus a filterable table) or CSV.
- Auto-save modes: manual only, on errors/conflicts, or after every transfer — with a custom folder.
- "Retry failed only" re-checks just the failed items and starts again.

**Windows integration**
- System tray: closing hides to the tray when enabled; the tray menu offers Show and Quit.
- Single instance: launching it again focuses the existing window.
- Explorer context menu entry "نقل بـ نَقَّال" on files and folders.
- Run at Windows startup (copies itself to `%LOCALAPPDATA%\VeloxFlow\VeloxFlow.exe` and registers under `Run`).
- Optional Ctrl+V interception in Explorer windows (off by default): pressing Ctrl+V on files in an Explorer window opens Velox Flow with those files and that folder as the destination, and as a move if you had cut them.

**Interface**
- Frameless window with a custom title bar.
- Dark and light themes.
- Compact mode (480×255) with always-on-top.
- Seven languages: Arabic (RTL), English, French, Spanish, German, Russian, Chinese.
- Optional soft chime when a transfer finishes.

### Requirements

- Windows 10 or 11, 64-bit.
- WebView2 Runtime — included in Windows 11 and in current Windows 10 updates.
- Nothing to install: the app is portable.

### Build from source

You need:
- **Rust** (stable). The crate uses `edition 2024`, so Rust 1.85 or newer.
- **Visual Studio Build Tools** with the "Desktop development with C++" workload and the Windows SDK.
- **Node.js 18+** only if you use the Tauri CLI. The frontend is plain HTML/CSS/JS with no bundler.

```bash
npm install          # once
npm run tauri dev    # run in development
npm run tauri build  # release build plus installers
```

Or without Node at all (the frontend directory is embedded into the executable at compile time):

```bash
cd src-tauri
cargo build --release
```

Output: `src-tauri/target/release/velox-flow.exe` — the same binary published in releases as `VeloxFlow.exe`.

A GitHub Actions workflow (`.github/workflows/build-windows.yml`) builds that executable on `windows-latest`; run it manually from the Actions tab or push a `v*` tag.

### Project layout

```
src/                      frontend (vanilla HTML/CSS/JS)
  index.html              window structure and all modals
  main.js                 UI logic: list, transfer, reports, settings (~1,600 lines)
  locales.js              strings for the seven languages
  styles.css              styling, dark and light themes
src-tauri/
  src/lib.rs              all Rust commands and the transfer engine (~1,700 lines)
  src/main.rs             entry point
  tauri.conf.json         window, bundle and icon configuration
  capabilities/           Tauri permissions
  icons/                  application icons
  Cargo.toml
.github/workflows/
  build-windows.yml       builds the executable on GitHub Actions
```

### Known limitations in 1.0.0

- Windows only. Explorer integration, startup, Ctrl+V interception and the lock/sleep/shutdown actions are Windows-specific.
- No resume: a cancelled transfer, or one interrupted by closing the app, restarts from the beginning, and the partial destination file is deleted on cancel.
- File content only: modification times, attributes and ACLs are not carried over.
- Symlinks and junctions are not followed.
- No hash verification after a transfer.
- No scheduling, and no queue that survives closing the app (lists are saved, progress is not).
- Speed and ETA are estimates over a short window (~0.4 s).
- Paths longer than the Windows MAX_PATH limit can fail.
- Report auto-save writes HTML only; CSV export is manual.
- `.velox` lists store absolute paths, so moving the source files breaks a saved list.
- No license has been chosen yet.

### Credits

Built by **WorkArounD** — [GitHub](https://github.com/WorkAroundEasy) · [Facebook](https://www.facebook.com/workaroundeasy/)
