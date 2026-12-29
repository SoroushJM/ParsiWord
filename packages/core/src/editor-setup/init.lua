vim.api.nvim_create_autocmd("BufReadPost", {
  group = vim.api.nvim_create_augroup("ParsiWord", { clear = true }),
  callback = function(event)
    local file = vim.api.nvim_buf_get_name(event.buf)
    local name = file:lower()
    if not (name:match("%.md$") or name:match("%.markdown$")) then return end
    if vim.bo[event.buf].buftype ~= "" or vim.fn.filereadable(file) ~= 1 then return end
    if vim.b[event.buf].parsiword_file == file then return end
    vim.b[event.buf].parsiword_file = file

    if vim.fn.has("win32") == 1 then
      vim.system({
        "powershell.exe", "-NoProfile", "-Command",
        "Invoke-Item -LiteralPath $env:PARSIWORD_FILE",
      }, { env = { PARSIWORD_FILE = file }, detach = true })
    else
      local opener = vim.fn.has("mac") == 1 and "open" or "xdg-open"
      vim.system({ opener, file }, { detach = true })
    end
  end,
})
