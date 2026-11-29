{{ '\n' -}}
{% for note in sections[''].get('md', {}) -%}
{{ note }}{{ '\n\n' -}}
{% endfor -%}
