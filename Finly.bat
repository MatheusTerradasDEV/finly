@echo off
setlocal
cd /d "%~dp0"

title Finly - Aplicativo local

where npm >nul 2>nul
if errorlevel 1 (
  echo Nao encontrei o npm. Instale o Node.js e tente abrir este arquivo novamente.
  pause
  exit /b 1
)

if not exist "node_modules\vite\bin\vite.js" (
  echo Preparando o Finly pela primeira vez. Instalando dependencias...
  call npm install
  if errorlevel 1 (
    echo Nao foi possivel instalar as dependencias.
    pause
    exit /b 1
  )
)

echo Abrindo o Finly no navegador...
call npm run dev -- --host 127.0.0.1 --open

echo.
echo O Finly foi encerrado. Feche esta janela quando terminar.
pause
