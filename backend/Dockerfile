FROM php:8.5-cli-alpine

RUN mv "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"

RUN apk add --no-cache --virtual .build-deps \
        $PHPIZE_DEPS \
        linux-headers \
    && docker-php-ext-install -j$(nproc) \
        pdo \
        pdo_mysql \
        pcntl \
        posix \
    && pecl install redis \
    && docker-php-ext-enable redis \
    && pear clear-cache \
    && apk del --no-cache .build-deps

COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

RUN mkdir -p /app
WORKDIR /app

EXPOSE 8787
CMD ["php", "start.php", "start"]
