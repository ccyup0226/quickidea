package com.quickidea.demo;

import com.quickidea.demo.framework.QuickSpring.Test;
import com.quickidea.demo.model.Product;
import com.quickidea.demo.repository.ProductRepository;
import com.quickidea.demo.service.ProductService;

import java.util.List;

/**
 * Zero-config unit test suite runnable straight from the editor gutter!
 */
public class ProductServiceTest {

    @Test
    public void shouldListPreseededProducts() {
        ProductService service = new ProductService(new ProductRepository());
        List<Product> items = service.listProducts();
        if (items.size() < 4) {
            throw new AssertionError("Expected at least 4 seeded products, got " + items.size());
        }
    }

    @Test
    public void shouldCreateAndRetrieveProduct() {
        ProductService service = new ProductService(new ProductRepository());
        Product created = service.createProduct("Low-Latency SSD", "Storage", 189.50, 20);
        if (created.getId() == null) {
            throw new AssertionError("Created product should have assigned ID");
        }
        Product fetched = service.findById(created.getId())
                .orElseThrow(() -> new AssertionError("Created product must be retrievable"));
        if (!"Low-Latency SSD".equals(fetched.getName())) {
            throw new AssertionError("Unexpected product name: " + fetched.getName());
        }
    }

    @Test
    public void shouldRejectBlankProductName() {
        ProductService service = new ProductService(new ProductRepository());
        try {
            service.createProduct("   ", "Hardware", 10.0, 1);
            throw new AssertionError("Expected IllegalArgumentException for blank name");
        } catch (IllegalArgumentException expected) {
            // Expected behavior verified
        }
    }
}
