package server

import (
	"encoding/json"
	"reflect"
	"regexp"
	"strings"
	"time"
)

type m = map[string]any

var pathParam = regexp.MustCompile(`\{(\w+)\}`)

func buildOpenAPI(routes []route, version string) []byte {
	schemas := m{}
	paths := m{}
	for _, rt := range routes {
		op := m{"tags": []string{rt.Tag}, "summary": rt.Summary, "operationId": operationID(rt)}
		if rt.Detail != "" {
			op["description"] = rt.Detail
		}
		params := []m{}
		for _, p := range pathParam.FindAllStringSubmatch(rt.Path, -1) {
			typ := "integer"
			if p[1] == "token" {
				typ = "string"
			}
			params = append(params, m{"name": p[1], "in": "path", "required": true, "schema": m{"type": typ}})
		}
		for _, p := range rt.Query {
			params = append(params, m{"name": p.Name, "in": "query", "description": p.Desc, "schema": m{"type": p.Type}})
		}
		if len(params) > 0 {
			op["parameters"] = params
		}
		if rt.Body != nil {
			op["requestBody"] = m{"required": true, "content": m{"application/json": m{"schema": schemaOf(reflect.TypeOf(rt.Body), schemas)}}}
		}
		responses := m{"default": m{"description": "Error", "content": m{"application/json": m{"schema": schemaOf(reflect.TypeOf(ErrorBody{}), schemas)}}}}
		if rt.Reply == nil {
			responses["204"] = m{"description": "Done"}
		} else {
			responses["200"] = m{"description": "OK", "content": m{"application/json": m{"schema": schemaOf(reflect.TypeOf(rt.Reply), schemas)}}}
		}
		op["responses"] = responses
		switch rt.Access {
		case public:
			op["security"] = []m{}
		case account:
			op["security"] = []m{{"token": []string{}}, {"session": []string{}}}
		default:
			op["security"] = []m{{"session": []string{}}}
		}
		item, _ := paths[rt.Path].(m)
		if item == nil {
			item = m{}
			paths[rt.Path] = item
		}
		item[strings.ToLower(rt.Method)] = op
	}
	doc, _ := json.Marshal(m{
		"openapi": "3.0.3",
		"info": m{"title": "Nêmathèque API", "version": version,
			"description": "Create an API token in Settings, then send it as `Authorization: Bearer nmt_...`. Read-only tokens can only use GET. Tokens cannot manage the account or the server."},
		"servers": []m{{"url": "/api/v1"}},
		"tags":    []m{{"name": "Inventory"}, {"name": "Print history"}, {"name": "Racks"}, {"name": "Wishlist"}, {"name": "Catalog"}, {"name": "Sharing"}, {"name": "Backup"}, {"name": "Account"}, {"name": "Administration"}, {"name": "Instance"}},
		"paths":   paths,
		"components": m{"schemas": schemas, "securitySchemes": m{
			"token":   m{"type": "http", "scheme": "bearer"},
			"session": m{"type": "apiKey", "in": "cookie", "name": cookieName},
		}},
	})
	return doc
}

func operationID(rt route) string {
	parts := strings.FieldsFunc(rt.Path, func(r rune) bool { return strings.ContainsRune("/{}-", r) })
	return strings.ToLower(rt.Method) + "_" + strings.Join(parts, "_")
}

func schemaOf(t reflect.Type, all m) m {
	switch {
	case t == reflect.TypeOf(time.Time{}):
		return m{"type": "string", "format": "date-time"}
	case t.Kind() == reflect.Struct && strings.HasPrefix(t.Name(), "Opt["):
		f, _ := t.FieldByName("V")
		s := schemaOf(f.Type, all)
		s["nullable"] = true
		return s
	}
	switch t.Kind() {
	case reflect.Pointer:
		s := schemaOf(t.Elem(), all)
		if _, isRef := s["$ref"]; !isRef {
			s["nullable"] = true
		}
		return s
	case reflect.Slice:
		return m{"type": "array", "items": schemaOf(t.Elem(), all)}
	case reflect.String:
		return m{"type": "string"}
	case reflect.Bool:
		return m{"type": "boolean"}
	case reflect.Float64:
		return m{"type": "number"}
	case reflect.Struct:
		name := t.Name()
		if strings.HasSuffix(t.PkgPath(), "/catalog") && name == "Filament" {
			name = "FilamentInput"
		}
		if _, done := all[name]; !done {
			props := m{}
			all[name] = m{"type": "object", "properties": props}
			addFields(t, props, all)
		}
		return m{"$ref": "#/components/schemas/" + name}
	default:
		return m{"type": "integer"}
	}
}

func addFields(t reflect.Type, props, all m) {
	for i := range t.NumField() {
		f := t.Field(i)
		if f.Anonymous {
			addFields(f.Type, props, all)
			continue
		}
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if name != "" && name != "-" {
			props[name] = schemaOf(f.Type, all)
		}
	}
}
