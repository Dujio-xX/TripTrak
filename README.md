# Trip Trak for Android

A standalone mileage tracker. It runs fully on the phone, with no account or server.

- **Users:** pick who is driving. Add and remove users on the Users tab.
- **Required fields:** starting location, starting mileage, ending location, ending mileage, and the date (with a calendar popup).
- **GPS trips:** tap **Start GPS trip** when you set off and **End trip** when you arrive. Trip Trak measures the route distance and fills in the starting and ending location and the ending mileage. It keeps recording with the screen off, and shows a notification while it does.
- **Confirmation:** every trip, GPS or typed in, shows a summary to confirm before it's saved.
- **History:** search and filter by user, year, month and category. Edit, repeat or delete trips.
- **PDF:** creates a mileage log with totals and a signature line. Save it to Drive, email it, and so on.
- **CSV export and backup/restore.**

GPS can't read the car's odometer. Starting mileage carries over from that user's last trip, so you only type it for the first trip. Ending mileage is starting mileage plus the GPS distance.

---

## Get the app on your phone (free, about 10 minutes, one time)

Android apps have to be "built" from this project into an `.apk` file. GitHub does that for free using the file `.github/workflows/build-apk.yml`.

1. **Create a GitHub account** at github.com, if you don't have one.
2. **Create a new repository:** tap **+** then **New repository**. Name it `TripTrak`, choose **Private**, and tap **Create repository**.
3. **Upload the files:** on the new repository page, click **uploading an existing file**. Unzip `TripTrak-android.zip` on a computer, open the `TripTrak` folder, select everything inside it (including the `.github` folder), and drag it onto the page. Click **Commit changes**.
   - If the `.github` folder didn't upload (some computers hide folders that start with a dot), click **Add file → Create new file**. Type `.github/workflows/build-apk.yml` as the name, paste in the contents of that file, and click **Commit changes**.
4. **Wait for the build:** open the **Actions** tab. A "Build Trip Trak APK" run starts by itself and takes about 5–8 minutes. A green check means it's done.
5. **Download it on your phone:** on the repository's main page, tap **Releases** (on the right, or near the bottom on a phone). Then tap **TripTrak.apk**.
6. **Install it:** open the downloaded file. Android will ask you to allow installs from your browser ("Install unknown apps"). Allow it, then tap **Install**.
7. Open **Trip Trak**, add a user, and when asked, allow **location** and **notifications**.

**Updates:** upload changed files to the same repository. A new release is built, and it installs over the old app without losing your trips.

**Trips stopping when the screen is off?** Go to Android Settings → Apps → Trip Trak → Battery and choose **Unrestricted**.

---

## For developers

- Capacitor 7 project. Web app in `www/`, Android project in `android/`.
- Plugins: `@capacitor-community/background-geolocation` (foreground-service GPS), Preferences (storage), Filesystem + Share (PDF/CSV), Local Notifications (notification permission).
- Street addresses come from OpenStreetMap Nominatim, with BigDataCloud as a fallback. They can be turned off in Settings.
- Build locally: `npm ci && npm run sync && cd android && ./gradlew assembleRelease` (needs JDK 21 and the Android SDK).
- `android/app/triptrak.keystore` is a fixed signing key (password `triptrak-android`) so updates install over each other. It's fine for personal sideloading. Use your own private key before publishing to the Play Store.
