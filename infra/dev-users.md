# Comptes de test (dev local uniquement)

| Identifiant | Mot de passe        |
|-------------|---------------------|
| alice       | causette-dev-alice  |
| bob         | causette-dev-bob    |

Créés avec :
```bash
docker compose exec mas mas-cli -c /config/config.yaml -c /secrets/mas-secrets.yaml manage register-user --yes --password <mdp> --display-name <Nom> <login>
```
