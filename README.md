# gitside

Painel lateral de git para o [Rex](https://www.superlogical.com/rex). Um arquivo só (`gitside.js`), Node, sem dependências.

Metade de cima: arquivos não commitados (`staged`, `changed`, `untracked`). Metade de baixo: histórico de commits.

## Teclas

| Tecla | O que faz |
|---|---|
| `Tab` | passa o cursor entre a metade de cima e a de baixo |
| `j` / `k` (ou setas) | move o cursor |
| `Enter` | abre o diff do arquivo ou do commit (`q` volta, `Espaço` pagina) |
| `Espaço` | stage / unstage do arquivo (metade de cima) |
| `o` | abre o `$EDITOR` ao lado, na primeira linha alterada (metade de cima) |
| `q` | sai |

## Instalar

```sh
mkdir -p ~/.config/rex
cp gitside.js ~/.config/rex/gitside.js
```

Para abrir com uma tecla, junte o conteúdo de `init.lua.example` ao seu `~/.config/rex/init.lua` e rode `rex config reload`. Ele cria a ação "Git: open side pane" (`cmd+shift+g`), que abre o painel ao lado do painel focado, no diretório dele.

Sem o `init.lua`, dá para abrir na mão dentro de um repo:

```sh
node gitside.js [DIR]
```

## O que só funciona abrindo pela ação do Rex

Quando aberto pela ação, o painel sabe qual painel está ao lado (`REX_GITSIDE_ANCHOR`). Por isso:

- ele segue o `cd` desse painel, a cada 3 segundos, e mostra "not a git repo" quando você sai de um repo;
- a tecla `o` sabe onde abrir o editor.

Aberto na mão, nada disso acontece.

## Notas

- O Rex desta versão ignora o `ratio` ao dividir, então o painel abre 50/50. Arraste a borda para ajustar.
- A coluna do autor só aparece quando há mais de um autor nos commits carregados (últimos 300).
- O `rex` precisa estar no PATH do shell em que o painel roda (usado para seguir o `cd` e abrir o editor).
