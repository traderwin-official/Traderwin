FROM node:22-alpine
ENV NODE_ENV=production
ENV PORT=8080
WORKDIR /app
COPY services/mt5-bridge/server.js ./server.js
COPY services/mt5-bridge/command-store.js ./command-store.js
COPY services/mt5-bridge/multi-tenant-server.js ./multi-tenant-server.js
USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","server.js"]
