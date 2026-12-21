package com.quickidea.demo.controller;

import com.quickidea.demo.framework.QuickSpring.DeleteMapping;
import com.quickidea.demo.framework.QuickSpring.GetMapping;
import com.quickidea.demo.framework.QuickSpring.PathVariable;
import com.quickidea.demo.framework.QuickSpring.PostMapping;
import com.quickidea.demo.framework.QuickSpring.RequestBody;
import com.quickidea.demo.framework.QuickSpring.RequestMapping;
import com.quickidea.demo.framework.QuickSpring.RestController;
import com.quickidea.demo.model.Product;
import com.quickidea.demo.service.ProductService;

import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * REST API exposing catalog endpoints automatically discovered by QuickIDEA's Spring Endpoints panel.
 */
@RestController
@RequestMapping("/api/products")
public class ProductController {
    private final ProductService productService;

    public ProductController(ProductService productService) {
        this.productService = productService;
    }

    @GetMapping
    public String listAll() {
        List<Product> products = productService.listProducts();
        String items = products.stream()
                .map(Product::toJson)
                .collect(Collectors.joining(","));
        return "{\"count\":" + products.size()
                + ",\"inventoryValue\":" + String.format("%.2f", productService.calculateTotalInventoryValue())
                + ",\"items\":[" + items + "]}";
    }

    @GetMapping("/health")
    public String health() {
        long usedMb = (Runtime.getRuntime().totalMemory() - Runtime.getRuntime().freeMemory()) / (1024 * 1024);
        return "{\"status\":\"UP\",\"service\":\"quickshop-demo\",\"jvmHeapUsedMb\":" + usedMb + "}";
    }

    @GetMapping("/{id}")
    public String getById(@PathVariable("id") Long id) {
        return productService.findById(id)
                .map(Product::toJson)
                .orElse("{\"error\":\"Product not found\",\"id\":" + id + "}");
    }

    @PostMapping
    public String create(@RequestBody String payload) {
        String name = extractString(payload, "name", "Unnamed Product");
        String category = extractString(payload, "category", "General");
        double price = extractNumber(payload, "price", 99.0);
        int stock = (int) extractNumber(payload, "stock", 10);
        Product created = productService.createProduct(name, category, price, stock);
        return created.toJson();
    }

    @DeleteMapping("/{id}")
    public String delete(@PathVariable("id") Long id) {
        boolean deleted = productService.removeProduct(id);
        return "{\"deleted\":" + deleted + ",\"id\":" + id + "}";
    }

    private String extractString(String json, String key, String fallback) {
        Matcher m = Pattern.compile("\"" + key + "\"\\s*:\\s*\"([^\"]+)\"").matcher(json);
        return m.find() ? m.group(1) : fallback;
    }

    private double extractNumber(String json, String key, double fallback) {
        Matcher m = Pattern.compile("\"" + key + "\"\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)").matcher(json);
        return m.find() ? Double.parseDouble(m.group(1)) : fallback;
    }
}