# LacreTrack

## Atualizar no servidor

O script `update_app` atualiza a branch `main` sem sobrescrever alterações
locais. Ele usa a autenticação Git já configurada no servidor e não armazena
tokens no projeto.

Depois de copiar o script para um diretório do `PATH`:

```bash
chmod +x /usr/local/bin/update_app
export LACRETRACK_DIR=/caminho/para/LacreTrack
update_app
```

Para deixar a variável disponível em novas sessões, adicione o `export` ao
`~/.bashrc` ou `~/.profile`. Também é possível informar o caminho diretamente:

```bash
update_app /caminho/para/LacreTrack
```