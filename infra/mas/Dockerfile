# MAS avec l'écran « C'est bien vous ? » de Causette (issues #7 et #8).
# MAS n'accepte pas de ne remplacer qu'un modèle de page via `templates.path` (il exige le jeu
# complet) : on part de l'image officielle et on n'écrase que la page de consentement.
# Version épinglée : templates/consent.html dérive de celle de cette version, à revoir à chaque montée.
FROM ghcr.io/element-hq/matrix-authentication-service:1.31.0

COPY templates/consent.html /usr/local/share/mas-cli/templates/pages/consent.html
