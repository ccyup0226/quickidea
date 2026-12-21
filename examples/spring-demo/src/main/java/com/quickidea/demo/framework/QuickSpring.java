package com.quickidea.demo.framework;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.reflect.Method;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;

/**
 * Lightweight zero-dependency Spring-compatible annotations and embedded JDK HttpServer
 * so QuickIDEA users can compile, launch, and test live REST APIs offline in under 1 second.
 */
public class QuickSpring {

    @Retention(RetentionPolicy.RUNTIME)
    public @interface SpringBootApplication {}

    @Retention(RetentionPolicy.RUNTIME)
    public @interface RestController {}

    @Retention(RetentionPolicy.RUNTIME)
    public @interface Service {}

    @Retention(RetentionPolicy.RUNTIME)
    public @interface Repository {}

    @Retention(RetentionPolicy.RUNTIME)
    public @interface RequestMapping {
        String value() default "";
    }

    @Retention(RetentionPolicy.RUNTIME)
    public @interface GetMapping {
        String value() default "";
    }

    @Retention(RetentionPolicy.RUNTIME)
    public @interface PostMapping {
        String value() default "";
    }

    @Retention(RetentionPolicy.RUNTIME)
    public @interface DeleteMapping {
        String value() default "";
    }

    @Retention(RetentionPolicy.RUNTIME)
    public @interface PathVariable {
        String value() default "";
    }

    @Retention(RetentionPolicy.RUNTIME)
    public @interface RequestBody {}

    @Retention(RetentionPolicy.RUNTIME)
    public @interface Test {}

    private record Route(String httpMethod, String path, Object controller, Method method) {}

    public static void run(Class<?> appClass, int port, Object... controllers) throws IOException {
        long start = System.currentTimeMillis();
        List<Route> routes = new ArrayList<>();

        for (Object ctrl : controllers) {
            Class<?> cls = ctrl.getClass();
            String base = "";
            if (cls.isAnnotationPresent(RequestMapping.class)) {
                base = cls.getAnnotation(RequestMapping.class).value();
            }
            for (Method m : cls.getDeclaredMethods()) {
                if (m.isAnnotationPresent(GetMapping.class)) {
                    routes.add(new Route("GET", joinPath(base, m.getAnnotation(GetMapping.class).value()), ctrl, m));
                } else if (m.isAnnotationPresent(PostMapping.class)) {
                    routes.add(new Route("POST", joinPath(base, m.getAnnotation(PostMapping.class).value()), ctrl, m));
                } else if (m.isAnnotationPresent(DeleteMapping.class)) {
                    routes.add(new Route("DELETE", joinPath(base, m.getAnnotation(DeleteMapping.class).value()), ctrl, m));
                }
            }
        }

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        server.createContext("/", exchange -> dispatch(exchange, routes));
        server.setExecutor(Executors.newFixedThreadPool(4));
        server.start();

        long bootMs = System.currentTimeMillis() - start;
        System.out.println("  ___        _      _    ___ ____  _____    _   ");
        System.out.println(" / _ \\ _   _(_) ___| | _|_ _|  _ \\| ____|  / \\  ");
        System.out.println("| | | | | | | |/ __| |/ /| || | | |  _|   / _ \\ ");
        System.out.println("| |_| | |_| | | (__|   < | || |_| | |___ / ___ \\");
        System.out.println(" \\__\\_\\\\__,_|_|\\___|_|\\_\\___|____/|_____/_/   \\_\\");
        System.out.println();
        System.out.println("Started " + appClass.getSimpleName() + " in " + bootMs + " ms on http://127.0.0.1:" + port);
        for (Route r : routes) {
            System.out.println("  Mapped [" + r.httpMethod() + "] " + r.path() + " -> " + r.controller().getClass().getSimpleName() + "." + r.method().getName() + "()");
        }
        System.out.println("Ready for requests! Try QuickIDEA's built-in Spring Endpoints -> HTTP Client.");
    }

    private static void dispatch(HttpExchange ex, List<Route> routes) throws IOException {
        String method = ex.getRequestMethod();
        String path = ex.getRequestURI().getPath();
        String body = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);

        for (Route route : routes) {
            if (!route.httpMethod().equalsIgnoreCase(method)) continue;
            String pathArg = matchPath(route.path(), path);
            if (pathArg != null) {
                try {
                    Object result;
                    int pcount = route.method().getParameterCount();
                    if (pcount == 0) {
                        result = route.method().invoke(route.controller());
                    } else if (pcount == 1) {
                        Class<?> pt = route.method().getParameterTypes()[0];
                        if (pt == Long.class || pt == long.class) {
                            result = route.method().invoke(route.controller(), Long.parseLong(pathArg));
                        } else if (!pathArg.isEmpty() && !route.path().equals(path)) {
                            result = route.method().invoke(route.controller(), pathArg);
                        } else {
                            result = route.method().invoke(route.controller(), body);
                        }
                    } else {
                        result = route.method().invoke(route.controller(), pathArg, body);
                    }
                    String json = result == null ? "{}" : result.toString();
                    sendJson(ex, 200, json);
                    return;
                } catch (Exception e) {
                    Throwable cause = e.getCause() != null ? e.getCause() : e;
                    sendJson(ex, 500, "{\"error\":\"" + escapeJson(String.valueOf(cause.getMessage())) + "\"}");
                    return;
                }
            }
        }
        sendJson(ex, 404, "{\"error\":\"Route not found\",\"method\":\"" + method + "\",\"path\":\"" + path + "\"}");
    }

    private static String matchPath(String pattern, String actual) {
        if (pattern.equals(actual)) return "";
        String[] pSegs = pattern.split("/");
        String[] aSegs = actual.split("/");
        if (pSegs.length != aSegs.length) return null;
        String captured = "";
        for (int i = 0; i < pSegs.length; i++) {
            if (pSegs[i].startsWith("{") && pSegs[i].endsWith("}")) {
                captured = aSegs[i];
            } else if (!pSegs[i].equals(aSegs[i])) {
                return null;
            }
        }
        return captured;
    }

    private static void sendJson(HttpExchange ex, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.getResponseHeaders().set("X-Powered-By", "QuickIDEA-ZeroPlugin-Runtime");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }

    private static String joinPath(String base, String sub) {
        String b = base.endsWith("/") ? base.substring(0, base.length() - 1) : base;
        String s = sub.startsWith("/") ? sub.substring(1) : sub;
        if (s.isEmpty()) return b.isEmpty() ? "/" : b;
        return (b.isEmpty() ? "" : b) + "/" + s;
    }

    public static String escapeJson(String s) {
        return s.replace("\\", "\\\\").replace("\"", "\\\"");
    }
}
