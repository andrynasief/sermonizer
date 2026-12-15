import json
import re
import threading
from functools import partial
from time import time


class FirebaseAccess:
    def __init__(self, path):
        config = json.loads(path.read_text(encoding="utf-8"))
        web = config["firebase"]
        self.web = {field: web[field] for field in ("apiKey", "authDomain", "projectId", "appId")}
        if not all(isinstance(value, str) and value for value in self.web.values()):
            raise ValueError("Fill in all four Firebase web app fields.")
        self.project = self.web["projectId"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", self.project):
            raise ValueError("Use the Firebase project ID from Project settings.")
        if self.web["authDomain"] != f"{self.project}.firebaseapp.com":
            raise ValueError("Use the Firebase project's default firebaseapp.com Auth domain.")
        emails = config["allowedEmails"]
        if not isinstance(emails, list) or not all(isinstance(email, str) and "@" in email for email in emails):
            raise ValueError("Set allowedEmails to a list of approved Google account addresses.")
        self.emails = {email.strip().casefold() for email in emails}

        import cachecontrol
        import requests
        from google.auth import exceptions
        from google.auth.transport.requests import Request
        from google.oauth2 import id_token

        self.verify_token = id_token.verify_firebase_token
        self.auth_error = exceptions.GoogleAuthError
        self.transport_error = exceptions.TransportError
        self.request = partial(Request(session=cachecontrol.CacheControl(requests.Session())), timeout=5)
        self.lock = threading.Lock()

    def verify(self, authorization):
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not token or len(token) > 8192:
            return 401, "Sign in with an approved Google account."
        try:
            with self.lock:
                claims = self.verify_token(
                    token, self.request, audience=self.project, clock_skew_in_seconds=30,
                )
        except self.transport_error:
            return 503, "Could not verify Firebase sign-in. Check the server's internet connection."
        except (ValueError, self.auth_error) as error:
            detail = str(error)
            if detail.startswith("Token used too early"):
                return 401, "Your Mac's clock differs from Google's. Turn on automatic date and time, then try again."
            if detail.startswith("Token expired"):
                return 401, "Google returned an expired sign-in. Check that your Mac's clock is set automatically."
            if detail.startswith(("Token has wrong audience", "Wrong issuer")):
                return 401, "Google returned a sign-in for a different Firebase project. Check Sermonizer's Firebase settings."
            if detail.startswith(("Certificate for key id", "Could not verify token signature", "Certificate key type")):
                return 401, "The server could not verify the Google sign-in signature."
            return 401, "The server could not validate the Google sign-in token."

        if claims.get("iss") != f"https://securetoken.google.com/{self.project}" or not claims.get("sub"):
            return 401, "This sign-in is for a different Firebase project."
        if claims["exp"] <= time():
            return 401, "Google returned an expired sign-in. Check that your Mac's clock is set automatically."
        email = claims.get("email", "")
        if (
            claims.get("email_verified") is not True
            or claims.get("firebase", {}).get("sign_in_provider") != "google.com"
            or email.casefold() not in self.emails
        ):
            return 403, "This email is not approved for Sermonizer."
        return 200, email
