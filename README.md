# Sermonizer operator sign-in

1. Create a separate Firebase project. In **Authentication → Sign-in method**, enable **Google**. In **Authentication → Settings → Authorized domains**, add `localhost` for local testing.
2. In **Project settings → General → Your apps**, register a **Web** app and copy the four Firebase web configuration fields below.
3. In the Sermonizer folder, save the following as `.secrets/firebase.json`. Replace the example values with your project's fields and the Google accounts that should be allowed to run Sermonizer. This file is ignored by Git.

```json
{
  "firebase": {
    "apiKey": "YOUR_FIREBASE_WEB_API_KEY",
    "authDomain": "YOUR_PROJECT_ID.firebaseapp.com",
    "projectId": "YOUR_PROJECT_ID",
    "appId": "YOUR_FIREBASE_WEB_APP_ID"
  },
  "allowedEmails": ["operator@example.com", "another-operator@example.com"]
}
```

Install the token verification packages using the same Python you use to run Sermonizer. For OpenAI mode:

```sh
python3 -m pip install google-auth requests CacheControl
python3 serve_live.py --provider openai
```

Open `http://localhost:8765/`. Click **Authorize**, select your approved Google account, then choose a model and API profile. Restart the server after changing the allowlist. Firestore and a Firebase service account key are unnecessary.

## Feed Mac audio into Sermonizer

Install [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole). In **System Settings → Sound → Output**, select **BlackHole 2ch**. If you want to hear playback too, create a [Multi-Output Device](https://github.com/ExistentialAudio/BlackHole/wiki/Getting-Started%3A-Creating-a-Multi-Output-Device) with BlackHole and your speakers or headphones. In Sermonizer, choose **Audio input → System audio (BlackHole)**, then click **Start Sermonizer** and play the audio. The browser may ask for microphone permission because BlackHole is presented as an audio input. Buzz can use BlackHole as well, but Sermonizer reads the audio directly from the device.

Sign-in requires internet access, including in local model mode. This server still listens only on the local machine. A hosted deployment requires HTTPS and configuration for the hosted origin in Firebase and on the server.
