# ygun.github.io

Личный сайт: [DotBG](dotbg/) и [карта терминов AI Coding Dictionary](ai-coding-dictionary/).

## Favicon

Иконки (SVG, ICO, PNG, `site.webmanifest`) генерируются из одного описания в `tools/favicon.mjs`:

```sh
node tools/favicon.mjs            # перегенерировать набор
node tools/favicon.mjs --preview  # плюс превью в %TEMP% для проверки мелких размеров
```

Цвета, скругление и геометрия «Y» — константы в начале скрипта.