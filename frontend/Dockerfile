# SupportFlow Frontend - Production Nginx Container
FROM nginx:1.27-alpine

LABEL maintainer="SupportFlow Engineering"
LABEL description="SupportFlow Customer Ticket Management System - Static Frontend & API Reverse Proxy"

# Remove default Nginx site config
RUN rm -f /etc/nginx/conf.d/default.conf

# Install dedicated Nginx reverse-proxy & static-serving configuration
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Copy static frontend assets (no backend code or database credentials)
COPY index.html login.html signup.html staff-login.html favicon.svg /usr/share/nginx/html/
COPY css/ /usr/share/nginx/html/css/
COPY js/ /usr/share/nginx/html/js/

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://127.0.0.1:80/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]

