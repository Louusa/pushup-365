# PushUp 365 AI — Défi 1 → 365 Pompes

Application web complète pour relever le défi de **1 pompe le 1er janvier, 2 le 2 janvier... jusqu'à 365 pompes le 31 décembre** avec des amis.

## Fonctionnalités

- **Validation Caméra + IA (coudes à 90°)** : détection de posture en temps réel via MediaPipe `PoseLandmarker` (`@mediapipe/tasks-vision`) avec squelette superposé et jauge d'angle du coude en direct.
  - Une pompe n'est comptée que si les coudes descendent jusqu'à **≤ 90°** puis remontent bras tendus.
  - Si la descente est insuffisante (`> 90°`), l'IA refuse la répétition et demande à voix haute de recommencer.
  - **Comptage à voix haute** immédiat en français (`SpeechSynthesis` + signaux Web Audio).
- **Multi-passages & Horodatage exact** : tu peux faire ton objectif en plusieurs fois (ex : 5 le matin + 10 le soir). Chaque passage validé par l'IA enregistre son heure exacte (`HH:MM:SS`).
- **Calendrier synchronisé & Stats** :
  - Vue mensuelle avec **le jour actuel agrandi** + vue annuelle des **365 jours**.
  - Jours **verts** quand validés, **rouges** quand manqués.
  - **Semaines vertes** : lorsqu'une semaine complète est validée, toute la ligne/semaine passe au vert.
  - Statistiques : jours réussis, pourcentage de réussite, jours restants, séries et semaines validées.
- **Comptes & Multi-groupes d'amis** :
  - Inscription et connexion par identifiant/mot de passe ou avec Google.
  - Crée plusieurs groupes de défi et compare le **taux de réussite** des membres en direct.
  - Rejoins ou invite via **lien direct (`/?join=CODE`)**, **code à 6 chiffres/lettres**, ou **QR Code** (généré hors-ligne + scanner caméra/image intégré).

## Démarrage

Pour activer la connexion Google, configure l'identifiant client OAuth Web dans `.env` :

```bash
GOOGLE_CLIENT_ID=ton-identifiant-client.apps.googleusercontent.com
```

```bash
./start.sh
# ou:
python3 server.py
```

Puis ouvre `http://127.0.0.1:8765` dans Chrome/Safari (utilise `localhost` ou `127.0.0.1` pour que l'accès caméra soit autorisé par le navigateur).

## Tests

```bash
python3 tests/test_app.py
node --test tests/test_pose_and_qr.mjs
```
