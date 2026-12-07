FROM python:3.12-slim

WORKDIR /app
COPY server.py .
COPY index.html style.css app.js model.js charts.js parser.js demo.js ./
COPY fixtures/ fixtures/

ENV PORT=8765
EXPOSE 8765
CMD ["python", "server.py"]
