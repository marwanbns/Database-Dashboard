# pg·lens

pg·lens est un explorateur PostgreSQL web **en lecture seule**. Il permet de parcourir plusieurs bases de données, de lire des conversations ou des documents découpés en chunks, et de préparer des modifications **sans jamais écrire en base** : chaque action génère un brouillon SQL (et son équivalent Python psycopg2) que l'on relit puis exécute soi-même.

## Fonctionnalités

### Exploration

* Vue « bulles » des bases sélectionnées
* Grille de données par table (recherche, pagination, filtres)
* Détection des clés primaires, clés étrangères, ENUM et contraintes CHECK
* Rechargement du schéma à la demande

### Utilisateurs & données liées

* Détection automatique de la table des utilisateurs
* Affichage de toutes les lignes qui référencent un utilisateur
* Copie de conversations (avec leurs messages) d'un utilisateur à un autre
* Duplication d'utilisateurs en brouillon

### Fils de discussion & 📄 Documents

* Lecture des conversations sous forme de chat (rendu Markdown)
* Lecture des documents et de leurs chunks dans l'ordre
* Contrôle d'intégrité : trous, doublons, contenus vides, dimensions d'embeddings, pages qui reculent
* Ouverture en plein écran dans un onglet dédié

### Brouillon

* Modifications, insertions, suppressions et `ALTER TABLE` en brouillon
* Export SQL (`psql`) ou script Python (`psycopg2`)
* Copier / Télécharger / annuler avec `Ctrl+Z`

---

# Structure du projet

```text
.
├── app.py              # serveur Flask + accès PostgreSQL
├── requirements.txt
└── static/
    ├── index.html
    ├── app.css
    ├── app.js          # interface + générateur SQL/Python
    └── vendor/         # marked + DOMPurify (embarqués)
```

---

# Technologies utilisées

### Backend

* Python 3
* Flask
* psycopg2
* PostgreSQL 16

### Frontend

* HTML / CSS / JavaScript (sans framework)

---

# Lancement

## Prérequis

* Python 3
* PostgreSQL (local ou distant)

## Installation

```bash
git clone https://github.com/marwanbns/Database-Dashboard.git
cd Database-Dashboard

pip install -r requirements.txt
```

## Démarrer l'application

```bash
python app.py
```

Puis ouvrir : http://127.0.0.1:8050

Renseigner l'hôte, le port, l'utilisateur et le mot de passe dans le panneau de droite, puis **« Lister les bases »**.

---

# Lecture seule

* Toutes les sessions sont ouvertes en `default_transaction_read_only` + `readonly=True`
* Aucune requête d'écriture n'est envoyée par l'application
* Les modifications restent dans le brouillon, à exécuter manuellement
* Pour un usage en production, privilégier un rôle dédié (`pg_read_all_data`)

---
 
# Captures d'écran
 
L'interface s'organise autour de plusieurs vues :
 
* Accueil (bulles des bases)
* Utilisateurs
* Fils de discussion
* Brouillon SQL / Python
 
![Home Page Screenshot](images/DatabasesPage.PNG)
![Users Page Screenshot](images/DataPage.PNG)
![Chat Screenshot](images/Data2Page.PNG)
![Thread Page Screenshot](images/UserPage.PNG)
 
---

# 👨‍💻 Dev

Développé par :

* Marwan Bns

---

# 📄 Licence

Voir le fichier :

```text
LICENSE
```