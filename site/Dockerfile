# Site du domaine produit : fichiers statiques servis par nginx (aucun build).
FROM nginx/nginx-unprivileged:alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html rejoindre.html style.css host.js rejoindre.js /usr/share/nginx/html/
COPY templates/ /etc/site/templates/
COPY docker-entrypoint.d/ /docker-entrypoint.d/

# Variables au déploiement :
#  - ANDROID_PACKAGE, ANDROID_CERT_SHA256 : pour /.well-known/assetlinks.json (obligatoires) ;
#  - APP_INSTALL_URL : lien « Installer l'appli » (facultative ; le bouton est masqué si elle est absente).
EXPOSE 8080
