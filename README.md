# Farmington App

A small, phone-first ride board for a country club transportation team.

**DEMO with invented data. Not connected to any club system.** The numbers are made up. The app only records head counts, never names.

## What it does

The point is simple: on game days, know how many people were brought to the stadium and how many still have to come back. When the number reaches zero, everyone is home and nobody has to wait around for stragglers.

The app is one screen:

- **The big number** at the top is how many people are still at the stadium waiting to come back. Under it: when the runs **Started** (the first run to the stadium) and **Ended** (the run that brought the last people back, or **Not ended yet**), then how many were brought and how many were brought back. At zero it turns green and says **Everyone is back. No need to wait.**
- **Log a run** in two steps (one driver, one 14-passenger van):
  1. **Where to?** **To the stadium** or **Back to Farmington**.
  2. **How many people?** Type the head count or use **−** and **+**. It always starts empty and stops at 14, the seats in the van.
  
  People brought to the stadium join one shared pool, which can grow past 14 over several runs. Going back, the count can never be higher than the people still waiting: with 3 waiting, the box stops at 3 and **+** is greyed out. With nobody waiting, **Back to Farmington** can't be picked.
- **Today's runs** lists every run with its time. **Undo** removes the most recent one if someone tapped wrong.
- **Reset demo**: tap once, then again within 4 seconds. It brings back the sample data on every phone (8 people still waiting at the stadium). In the live test this button is **Start a new game (clear the count)** and clears the count to zero.
- Double tap does not zoom. Pinch with two fingers still does.
- In the live test, every signed-in screen updates by itself. Under the times it says **Count checked** and the time this phone last heard from the server. The app also listens afresh when a phone is unlocked or the page comes back on screen, and checks the server every 20 seconds while the page is open.

Head counts only, never names.

## Two modes

| Mode | When | What happens |
|---|---|---|
| **Local demo mode, not synced** | `firebase-config.js` still has the `PASTE_...` placeholders | Each phone keeps its own data. Phones do not see each other. |
| **Live test** | You pasted your Firebase values into `firebase-config.js` | Everyone signs in first. Every phone sees the same count, and a tap on one phone shows on the others within a second or two. The count starts at zero, with no sample data. **Drivers** log runs. **Viewers** (for example the transportation managers) follow the count, the times and the runs, but can't change anything. |

A small label under the app name shows which mode you are in. When a synced phone loses signal it shows **Offline, will sync**. Anything done offline is kept on the phone and sent when the signal returns.

---

## Part 1: Create the free Firebase project (about 10 minutes)

Firebase is Google's service that keeps the shared data. The free plan ("Spark") is enough for this demo and does not ask for a credit card.

Google sometimes renames buttons. If a label below looks slightly different, pick the closest match.

### 1. Create the project
1. On a computer, go to **https://console.firebase.google.com** and sign in with a Google account.
2. Click **Create a new Firebase project** (it may say **Create a project** or **Get started by setting up a Firebase project**).
3. Type a name, for example `farmington-demo`. Click **Continue**.
4. If asked to accept the Firebase terms, tick the box and click **Continue**.
5. If you see a page about **Gemini in Firebase** or **AI assistance**, leave it as it is and click **Continue**.
6. On the **Google Analytics** page, switch it **off** (not needed). Click **Create project**.
7. Wait until it says your project is ready. Click **Continue**. You are now on the project's home page.

### 2. Add a web app and copy its settings
1. On the project home page, find **Get started by adding Firebase to your app** and click the round **`</>`** icon (Web).
   *If you don't see it: click the gear icon ⚙ next to "Project Overview" at the top left → **Project settings** → scroll to **Your apps** → click **`</>`**.*
2. **App nickname**: type `Farmington App`. Leave **Also set up Firebase Hosting** unticked. Click **Register app**.
3. You now see a box of code. If there are two options, choose **Use a `<script>` tag**. Look for the part that looks like this:
   ```js
   const firebaseConfig = {
     apiKey: "AIzaSy...",
     authDomain: "farmington-demo.firebaseapp.com",
     projectId: "farmington-demo",
     storageBucket: "farmington-demo.firebasestorage.app",
     messagingSenderId: "1234567890",
     appId: "1:1234567890:web:abc123"
   };
   ```
4. Keep this page open. You will copy these six values in the next step. (You can always find them again under ⚙ → **Project settings** → **Your apps**.)
5. Click **Continue to console** when you are done.

### 3. Paste the settings into `firebase-config.js`
You can do this straight on the GitHub website:
1. Open this repository on GitHub and click the file **`firebase-config.js`**.
2. Click the **pencil icon** (Edit this file) at the top right of the file.
3. Replace each placeholder with the matching value from Firebase. Keep the quote marks. For example change
   `apiKey: "PASTE_API_KEY_HERE",` to `apiKey: "AIzaSy...your value...",`
   Do the same for `authDomain`, `projectId`, `storageBucket`, `messagingSenderId` and `appId`.
4. Click **Commit changes...**, then **Commit changes** again in the box that opens.

These values are not passwords. Firebase expects them to sit in the web page. What protects the database is the rules in step 5.

### 4. Create the Firestore database
1. In the Firebase console's left menu, open **Build** (it may be called **Databases & Storage**) and click **Firestore Database** (or **Firestore**).
2. Click **Create database**.
3. If asked for an **edition**, choose **Standard edition**. Click **Next**.
4. **Database ID**: leave it as `(default)`.
5. **Location**: pick one near the club, for example `nam5 (United States)`. You can't change this later, but any choice works for a demo. Click **Next**.
6. Choose **Start in production mode**. Click **Create**. Wait a few seconds until the empty database appears.

### 5. Turn on sign-in and add the accounts
1. In the left menu, open **Build** (or **Security**) and click **Authentication**, then **Get started**.
2. Under **Sign-in method**, click **Email/Password**, switch on the first toggle (**Email/Password**), leave **Email link** off, and click **Save**.
3. Open the **Users** tab and click **Add user** once for each person: their email and a starting password. Add yourself, each driver, and anyone who should follow the count. Tell each person their password. They can set their own later with **Forgot password?** on the sign-in screen.
4. Recommended: open the **Settings** tab, then **User actions**, untick **Enable create (sign-up)** and save. Then only you can add accounts.

### 6. Say who is a driver and who only follows the count
1. Back in **Firestore Database**, open the **Data** tab and click **Start collection**.
2. **Collection ID**: `farmingtonAccess`. Click **Next**.
3. **Document ID**: `people`.
4. Add a field: name `drivers`, type **array**. Add one **string** item per driver email, including your own.
5. Add a second field: name `viewers`, type **array**. Add one **string** item per email that should only follow the count.
6. Click **Save**.

To give someone access later, add their account in step 5 and their email to one of these two lists. To take it away, remove the email from the list. Emails here must match the accounts exactly (capital letters don't matter).

### 7. Paste the security rules
1. Still in Firestore, click the **Rules** tab at the top.
2. Delete everything in the box and paste this:
   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       function people() {
         return get(/databases/$(database)/documents/farmingtonAccess/people).data;
       }
       function isDriver() {
         return request.auth != null && request.auth.token.email.lower() in people().drivers;
       }
       function isViewer() {
         return request.auth != null && request.auth.token.email.lower() in people().viewers;
       }

       // The access list: people on it can read it. Change it only in the console.
       match /farmingtonAccess/people {
         allow read: if isDriver() || isViewer();
       }

       // The ride board: drivers change it, viewers follow it.
       match /farmingtonDemo/{docId} {
         allow read: if isDriver() || isViewer();
         allow write: if isDriver();
       }
     }
   }
   ```
3. Click **Publish**.

> **Important:** type every email in the two lists in **lower case**, because the rules compare lower case. Only signed-in people on the lists can see or change anything. The app records head counts only, never names of passengers.

Your Firebase setup is done. The first time a driver signs in, the app creates an empty count.

---

## Part 2: Put the app online with GitHub Pages (about 5 minutes)

This gives you a web link that opens the app on any phone.

1. Make sure the files are on the `main` branch (merge the pull request into `main` on GitHub first).
2. On GitHub, open the repository and click **Settings** (top menu, gear icon).
3. In the left menu click **Pages**.
4. Under **Build and deployment** → **Source**, choose **Deploy from a branch**.
5. Under **Branch**, choose **main** and **/ (root)**. Click **Save**.
6. Wait 1 to 2 minutes, then refresh the page. A box at the top shows **Your site is live at** followed by a link, usually `https://<your-github-name>.github.io/<repository-name>/`.
7. Open that link on your phone. Tip: in the phone browser use **Share → Add to Home Screen** so it opens like an app.

On a free GitHub account, Pages only works for **public** repositories. If the Pages page says you need to upgrade, change the repository to public under **Settings → General → Danger Zone → Change visibility**. Everything in it is invented demo data.

After any later change to the files on `main` (for example editing `firebase-config.js`), GitHub updates the site by itself within a minute or two. Refresh the page on the phone to get it.

---

## Part 3: Try the live test

1. Open the link on two phones (or a phone and a computer) and sign in with a driver account on both.
2. Check the label under the app name says **Live sync on** on both.
3. On phone A, log a run **To the stadium** with 6 people. Within a second or two phone B shows 6 waiting, **Started** shows the time, and the run appears in **Today's runs**.
4. On phone B, log a run **Back to Farmington** with 6. The number drops to zero on both phones and **Ended** shows the time.
5. Sign in on a third device with a viewer account. It shows the same count and times, without the **Log a run** form.
6. To test a weak signal, turn on airplane mode on one driver phone: the label changes to **Offline, will sync**. Log a run, turn airplane mode off, and watch the other phone catch up.
7. Before the real game, tap **Start a new game (clear the count)** twice so everyone starts at zero.

---

## Files

| File | What it is |
|---|---|
| `index.html` | The page layout |
| `styles.css` | Colours and layout |
| `app.js` | Draws the screens and handles taps |
| `logic.js` | The shared rules (the stadium pool and the sample data) |
| `store-local.js` | Local mode: saves in this browser only |
| `store-firebase.js` | Live test: sign-in roles, Firestore live listeners, safe counting with transactions, offline handling |
| `firebase-config.js` | Your Firebase settings (placeholders until you fill them in) |
| `tests/` | Automated checks for developers (not used by the app) |

## For developers: running the checks

- `node --test tests/sync.test.js` runs the sync and counting rules (Node 18 or newer, no install). The sync checks use a fake in-memory Firestore.
- `node tests/driver-screen-check.js` signs in a driver and a viewer on a fake Firebase whose live updates arrive one change late, as on a phone, and checks what the driver's screen shows after each run, return, undo and new game (needs `npm i jsdom`).
- `node tests/browser-check.js` runs the real page as two phones side by side in a headless browser (needs Playwright).

No build step and no other dependencies. The Firebase web SDK (version 12.19.0) loads from Google's CDN at `www.gstatic.com` only in the live test.
