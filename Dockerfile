# Visión en la nube (Render). Solo la interfaz y el servidor: el puente, el agente, los scripts de
# Windows y la configuración personal se quedan en el PC (ver .dockerignore).
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY index.html acceso.html privacidad.html sw.js manifest.json icon-192.png icon-512.png icon-maskable-512.png vision-icono.ico ./
USER node
# Render indica el puerto en $PORT; en local se usa 3000
EXPOSE 3000
CMD ["node", "server/index.js"]
