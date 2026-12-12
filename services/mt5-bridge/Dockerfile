FROM node:22-alpine
ENV NODE_ENV=production
ENV PORT=8080
WORKDIR /app

# Preserve the repository-relative module layout. The multi-tenant bridge imports
# shared execution, evidence, strategy and risk modules from ../../lib.
COPY lib ./lib
COPY services/mt5-bridge ./services/mt5-bridge

USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","services/mt5-bridge/server.js"]
