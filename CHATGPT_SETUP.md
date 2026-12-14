# Подключение ChatGPT и Codex

## Ваш тариф

Пользователь подтвердил личную рабочую область Free, Plus или Pro. Актуальная страница OpenAI указывает полное подключение собственного MCP через веб-версию ChatGPT для Business и Enterprise/Edu. Для персональной рабочей области применим локальный Codex при наличии доступа к этому продукту. Собственный MCP напрямую к личной веб-версии не подключён. [Доступность по тарифам](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) · [Codex и тарифы](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)

## Codex через локальный stdio

Для поиска по архивной библиотеке доступны десять инструментов `archive_*`. В конфигурации назначьте `FSRA_LIBRARY_DIR=C:/ArchiveResearch/ArchiveLibrary`. Пример запроса и полный перечень инструментов приведены в локальной документации. [Архивный MCP](PERSON_RESEARCH.md)

В рабочей копии `C:\ArchiveResearch\FamilySearch-Research-Assistant` подготовлен локальный `.codex/config.toml` с сервером `familysearch`. Откройте указанную папку в Codex как основной проект. Codex загрузит файл после вашего подтверждения доверия именно этой папке. Проверка без подтверждения показала, что локальная конфигурация ожидаемо пропускается. Временная конфигурация для шести проверочных вызовов уже отработала. [Доверие настройкам проекта](https://learn.chatgpt.com/docs/config-file/config-basic)

Если нужен сервер и в других проектах, его можно отдельно зарегистрировать глобально.

```powershell
Set-Location 'C:\ArchiveResearch\FamilySearch-Research-Assistant'
$server = (Resolve-Path .\src\mcp.ts).Path
codex mcp add familysearch --env 'FSRA_TESSERACT=C:\Program Files\Tesseract-OCR\tesseract.exe' --env 'TESSDATA_PREFIX=C:\ArchiveResearch\OcrLanguages' --env 'FSRA_OLLAMA_PORT=11436' -- node "$server"
codex mcp list
```

Затем в новом чате попросите создать дело по известным ФИО, месту и году, предложить подходящие коллекции, импортировать явно указанный локальный файл, запустить OCR либо Vision, сохранить вручную сверенный источник и экспортировать отчёт. Возвращается путь к отчёту. Для файлов и текста используйте локальные команды. Встроенный клиент Codex Desktop 0.174.0-alpha.17 успешно выполнил все шесть локальных операций на общедоступном документе через временную MCP-конфигурацию. Если `codex --version` показывает старую версию 0.115.0, которая не читает текущую конфигурацию, обновите CLI или используйте актуальный клиент Codex Desktop. Общая конфигурация для проверки не редактировалась. [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

Если OCR ещё не добавлен к PATH, указанные выше переменные используют Tesseract и русский пакет, настроенные при проверке. Для CPU Vision в конфигурации предусмотрено значение `tool_timeout_sec = 950` в секции `[mcp_servers.familysearch]`. В тесте Ollama используется локально на порту 11436. В README есть команда запуска с этим портом и отключёнными облачными функциями.

## ChatGPT Business и Enterprise/Edu

При наличии поддерживаемой рабочей области, прав и отдельного согласия настройте приватный Secure MCP Tunnel по инструкции OpenAI. Сопоставьте туннель с нужной рабочей областью, запустите `node src/mcp.ts --planner-only` через клиент туннеля и выберите **Plugins → Add custom MCP server → Tunnel**. В таком режиме доступны только план и рекомендации по коллекциям. На этой машине внешний доступ и туннель не включались. [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
