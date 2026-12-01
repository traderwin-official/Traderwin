FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY services/scalping-worker/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund && mkdir -p /app/lib
COPY services/scalping-worker/index.js ./index.js
# Shared modules imported from ../../lib by the source worker path.
COPY lib/scalping-tick-order.js /lib/scalping-tick-order.js
COPY lib/scalping-market-data-gap.js /lib/scalping-market-data-gap.js
COPY lib/scalping-trade-refresh.js /lib/scalping-trade-refresh.js
COPY lib/scalping-gap-review.js /lib/scalping-gap-review.js
COPY lib/scalping-entry-attempts.js /lib/scalping-entry-attempts.js
COPY lib/deriv-demo-connection.js /lib/deriv-demo-connection.js
COPY lib/supabase-project-guard.js /lib/supabase-project-guard.js
COPY lib/scalping-engine.js ./lib/scalping-engine.js
COPY lib/scalping-execution.js ./lib/scalping-execution.js
COPY lib/scalping-paper-adapter.js ./lib/scalping-paper-adapter.js
COPY lib/scalping-session-eligibility.js ./lib/scalping-session-eligibility.js
COPY lib/usd-conversion.js ./lib/usd-conversion.js
COPY lib/deriv-public-quote.js ./lib/deriv-public-quote.js
COPY lib/market-intelligence.js ./lib/market-intelligence.js
COPY lib/market-intelligence-explanation.js ./lib/market-intelligence-explanation.js
COPY lib/market-intelligence-gate.js ./lib/market-intelligence-gate.js
COPY lib/scalping-trade-concurrency.js ./lib/scalping-trade-concurrency.js
COPY lib/gdelt-news-risk.js ./lib/gdelt-news-risk.js
COPY lib/xaus-gold-reference.js ./lib/xaus-gold-reference.js
COPY lib/standard-bullion-gold-reference.js ./lib/standard-bullion-gold-reference.js
EXPOSE 8080
USER node
CMD ["node", "index.js"]
COPY lib/biquote-calendar-risk.js ./lib/biquote-calendar-risk.js
COPY lib/scalping-entry-lock.js ./lib/scalping-entry-lock.js
