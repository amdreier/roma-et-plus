# Local development only; production Apache configuration is Phase 9.
FROM php:8.4-cli-bookworm
WORKDIR /app
COPY apps/frontend/public ./public
COPY apps/frontend/src ./src
COPY apps/frontend/templates ./templates
USER www-data
EXPOSE 8080
CMD ["php", "-d", "display_errors=0", "-S", "0.0.0.0:8080", "-t", "public", "public/index.php"]
